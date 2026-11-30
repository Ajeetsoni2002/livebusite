import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcrypt";
import request from "supertest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { PDFDocument, PDFName, degrees } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  User,
  Paper,
  Note,
  FileAsset,
  ProcessingJob,
  Setting,
} from "../src/modules/models.js";

let db: MongoMemoryReplSet, app: any;
before(async () => {
  db = await MongoMemoryReplSet.create({
    binary: {
      downloadDir: resolve(
        process.cwd(),
        process.cwd().endsWith("backend")
          ? "../node_modules/.cache/mongodb-memory-server"
          : "node_modules/.cache/mongodb-memory-server",
      ),
    },
    replSet: { count: 1 },
  });
  await mongoose.connect(db.getUri());
  const { createApp } = await import("../src/app.js");
  app = createApp();
});
after(async () => {
  await mongoose.disconnect();
  await db?.stop();
});
beforeEach(async () => {
  for (const model of [User, Paper, Note, ProcessingJob, Setting])
    await (model as any).deleteMany({});
  // Most tests read page text, so they use the vector stamp; the burn test clears this.
  await Setting.create({ key: "watermark", value: { burnIn: false } });
});
async function imagePages(bytes: Buffer) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().map((page) => {
    const xobjects = page.node.Resources()?.lookup(PDFName.of("XObject"));
    const names = (xobjects as any)?.keys?.() || [];
    return names.filter(
      (name: any) =>
        String(
          (pdf.context.lookup((xobjects as any).get(name)) as any)?.dict?.get(
            PDFName.of("Subtype"),
          ),
        ) === "/Image",
    ).length;
  });
}
/**
 * Share of pixels in the middle of the page (away from the site strip and footer) that
 * stay dark after a "black and white" cleanup: everything lighter than `threshold`
 * turned white. Rendered at the burn resolution, so the dots keep their size.
 */
async function darkRatio(bytes: Buffer, threshold: number, pageNumber = 1) {
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 })
    .promise;
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({
    scale: 1800 / Math.max(base.width, base.height),
  });
  const factory = doc.canvasFactory as any;
  const width = Math.ceil(viewport.width),
    height = Math.ceil(viewport.height);
  const surface = factory.create(width, height);
  await page.render({
    canvasContext: surface.context,
    viewport,
    background: "white",
  } as any).promise;
  const top = Math.round(height * 0.2),
    bottom = Math.round(height * 0.8);
  const { data } = surface.context.getImageData(0, top, width, bottom - top);
  let dark = 0;
  for (let i = 0; i < data.length; i += 4)
    if ((data[i] * 77 + data[i + 1] * 151 + data[i + 2] * 28) >> 8 < threshold)
      dark++;
  factory.destroy(surface);
  await doc.loadingTask.destroy();
  return dark / (data.length / 4);
}
/** Share of rendered pixels that are not white; the tiled stamp adds a lot of them. */
async function inkRatio(bytes: Buffer, pageNumber = 1) {
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 })
    .promise;
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 0.5 });
  const factory = doc.canvasFactory as any;
  const surface = factory.create(
    Math.ceil(viewport.width),
    Math.ceil(viewport.height),
  );
  await page.render({ canvasContext: surface.context, viewport } as any)
    .promise;
  const { data } = surface.context.getImageData(
    0,
    0,
    surface.canvas.width,
    surface.canvas.height,
  );
  let ink = 0;
  for (let i = 0; i < data.length; i += 4)
    if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) ink++;
  factory.destroy(surface);
  await doc.loadingTask.destroy();
  return ink / (data.length / 4);
}

async function account(role: string, trusted = false) {
  return User.create({
    email: `${role}@example.test`,
    name: `${role} fixture`,
    role,
    trusted,
    mustChangePassword: false,
    passwordHash: await bcrypt.hash("TestPassword!12345", 12),
    // Contributors must have a payment QR on file before they can upload.
    ...(role === "contributor"
      ? { profile: { paymentQrKey: "payment-qr/fixture.png" } }
      : {}),
  });
}
async function login(role: string) {
  const agent = request.agent(app);
  const csrf = (await agent.get("/api/auth/csrf")).body.data.token;
  await agent
    .post("/api/auth/login")
    .set("X-CSRF-Token", csrf)
    .send({ email: `${role}@example.test`, password: "TestPassword!12345" });
  return { agent, csrf };
}
async function offering() {
  const { University, Program, Branch, Semester, Subject, SubjectOffering } =
    await import("../src/modules/models.js");
  const s = new mongoose.Types.ObjectId().toString().slice(-6);
  const university = await University.create({ name: "U", slug: `u-${s}` });
  const program = await Program.create({
    name: "P",
    slug: `p-${s}`,
    university: university._id,
  });
  const branch = await Branch.create({
    name: "B",
    slug: `b-${s}`,
    program: program._id,
  });
  const semester = await Semester.create({
    name: "Semester 1",
    slug: `s-${s}`,
    number: 1,
    program: program._id,
  });
  const subject = await Subject.create({
    name: "Fixture Chemistry",
    slug: `c-${s}`,
    code: `FX-${s.toUpperCase()}`,
  });
  return {
    code: subject.code,
    offering: await SubjectOffering.create({
      subject: subject._id,
      program: program._id,
      branch: branch._id,
      semester: semester._id,
    }),
  };
}
async function samplePdf(text: string, rotate = false) {
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]).drawText(text, { x: 60, y: 760, size: 14 });
  const landscape = pdf.addPage([842, 595]);
  landscape.drawText("Question 2", { x: 60, y: 520, size: 14 });
  if (rotate) landscape.setRotation(degrees(90));
  return Buffer.from(await pdf.save());
}
async function pageTexts(bytes: Buffer) {
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 })
    .promise;
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++)
    pages.push(
      (await (await doc.getPage(n)).getTextContent()).items
        .map((item: any) => item.str)
        .join(" "),
    );
  await doc.loadingTask.destroy();
  return pages;
}
async function publicPdf(id: string) {
  const preview = await request(app).get(`/api/papers/${id}/preview`);
  assert.equal(preview.status, 302);
  return (await request(app).get(preview.headers.location).buffer(true)).body;
}
async function upload(
  who: { agent: any; csrf: string },
  role: string,
  offeringId: unknown,
  file: Buffer,
  status?: string,
) {
  return who.agent
    .post(`/api/${role}/papers`)
    .set("X-CSRF-Token", who.csrf)
    .field(
      "metadata",
      JSON.stringify({
        title: "Watermark fixture",
        offerings: [String(offeringId)],
        year: 2025,
        ...(status ? { status } : {}),
      }),
    )
    .attach("file", file, {
      filename: "fixture.pdf",
      contentType: "application/pdf",
    });
}

test("watermark text uses only the first subject code and drops an empty placeholder", async () => {
  const { renderWatermarkText } =
    await import("../src/processing/watermark.js");
  assert.equal(
    renderWatermarkText("{subjectCode} | Ajeet Soni", "CSE-703"),
    "CSE-703 | Ajeet Soni",
  );
  assert.equal(
    renderWatermarkText("{subjectCode} | Ajeet Soni", ""),
    "Ajeet Soni",
  );
});

test("new uploads stay private until every page is watermarked; the original is kept", async () => {
  const { runNextJob } = await import("../src/processing/jobs.js");
  await Setting.deleteMany({}); // defaults: the watermark is burned into page images
  await account("contributor", true);
  const contributor = await login("contributor");
  const { offering: o } = await offering();
  const file = await samplePdf("Question 1", true);
  const created = await upload(contributor, "contributor", o._id, file);
  assert.equal(created.status, 201);
  const id = created.body.data._id;
  assert.equal(created.body.data.status, "published");
  // Published but held: the public cannot read the unmarked file.
  const held = await request(app).get(`/api/papers/${id}/preview`);
  assert.equal(held.status, 409);
  assert.equal(held.body.error.code, "PREPARING");
  const own = await contributor.agent.get(
    `/api/contributor/papers/${id}/processing`,
  );
  assert.equal(own.body.data.watermark.status, "queued");

  assert.equal(await runNextJob(), true, "watermark job");
  assert.equal(await runNextJob(), true, "cover thumbnail job");
  assert.equal(await runNextJob(), true, "content fingerprint job");
  assert.equal(await runNextJob(), false);
  const item: any = await Paper.findById(id).lean();
  assert.equal(item.watermark.status, "done");
  assert.equal(item.watermark.hold, false);
  assert.equal(item.fingerprint.by, "server");
  assert.equal(item.fingerprint.pages.length, 2);
  assert.notEqual(String(item.asset), String(item.files.original));
  const original: any = await FileAsset.findById(item.files.original);
  assert.equal(original.hash, createHash("sha256").update(file).digest("hex"));

  // Burned: every page is one image, nothing is left as text to strip, and the
  // watermark visibly adds ink compared with the unmarked original.
  const marked = await publicPdf(id);
  assert.deepEqual(await imagePages(marked), [1, 1]);
  const pages = await pageTexts(marked);
  assert.equal(pages.length, 2);
  for (const text of pages) assert.equal(text.trim(), "");
  assert.ok(
    (await inkRatio(marked)) > (await inkRatio(file)) * 3,
    "the burned page carries the stamp",
  );
  // A "black and white" cleanup (every pixel lighter than mid-grey turned white),
  // which erases a faint tint, still leaves the watermark's dots in the body of the
  // page, where the original has no ink at all.
  assert.equal(await darkRatio(file, 160), 0);
  const surviving = await darkRatio(marked, 160);
  assert.ok(surviving > 0.002, `dots left after cleanup: ${surviving}`);
  const pdf = await PDFDocument.load(marked);
  assert.match(String(pdf.getKeywords()), /buit-watermark.*buit-burned/);
  for (const page of pdf.getPages()) {
    const links = page.node
      .Annots()
      ?.asArray()
      .map((ref) => String(pdf.context.lookup(ref)));
    assert.ok(links?.some((a) => a.includes("(http://localhost:5173/)")));
  }
  // The source's second page was landscape rotated by 90 degrees, so it displayed
  // upright; the burned page has that rotation baked in and no /Rotate left.
  const [first, second] = pdf.getPages();
  assert.ok(first.getHeight() > first.getWidth());
  assert.ok(second.getHeight() > second.getWidth());
  assert.equal(second.getRotation().angle, 0);
  const listed = (await request(app).get("/api/papers")).body.data[0];
  assert.equal("files" in listed || "watermark" in listed, false);
});

test("PDFs that already carry the name keep it but still get the clickable site link", async () => {
  const { runNextJob } = await import("../src/processing/jobs.js");
  await account("admin");
  const admin = await login("admin");
  const { offering: o, code } = await offering();
  const created = await upload(
    admin,
    "admin",
    o._id,
    await samplePdf("BE-102 - Ajeet Soni"),
    "published",
  );
  while (await runNextJob());
  const item: any = await Paper.findById(created.body.data._id).lean();
  assert.equal(item.watermark.status, "done");
  assert.notEqual(String(item.asset), String(item.files.original));
  const bytes = await publicPdf(String(item._id));
  const pages = await pageTexts(bytes);
  for (const text of pages) {
    assert.match(text, /BUIT Papers .*\| localhost:5173/);
    assert.doesNotMatch(text, new RegExp(`${code} \\| Ajeet Soni`));
  }
  const pdf = await PDFDocument.load(bytes);
  for (const page of pdf.getPages()) {
    const links = page.node
      .Annots()
      ?.asArray()
      .map((ref) => String(pdf.context.lookup(ref)));
    assert.ok(links?.some((a) => a.includes("(http://localhost:5173/)")));
  }
});

test("a PDF that carries its own text watermark is still burned, so that one cannot be stripped either", async () => {
  const { runNextJob } = await import("../src/processing/jobs.js");
  await Setting.deleteMany({}); // defaults: burn
  await account("admin");
  const admin = await login("admin");
  const { offering: o } = await offering();
  const created = await upload(
    admin,
    "admin",
    o._id,
    await samplePdf("BE-102 - Ajeet Soni"),
    "published",
  );
  while (await runNextJob());
  const item: any = await Paper.findById(created.body.data._id).lean();
  assert.equal(item.watermark.status, "done");
  const bytes = await publicPdf(String(item._id));
  assert.deepEqual(await imagePages(bytes), [1, 1]);
  for (const text of await pageTexts(bytes)) assert.equal(text.trim(), "");
  const pdf = await PDFDocument.load(bytes);
  const keywords = String(pdf.getKeywords());
  assert.match(keywords, /buit-sitelink/);
  assert.match(keywords, /buit-burned/);
  // No second stamp was added over the PDF's own.
  assert.doesNotMatch(keywords, /buit-watermark/);
  for (const page of pdf.getPages()) {
    const links = page.node
      .Annots()
      ?.asArray()
      .map((ref) => String(pdf.context.lookup(ref)));
    assert.ok(links?.some((a) => a.includes("(http://localhost:5173/)")));
  }
});

test("watermark settings are admin-only; re-apply re-marks outdated items in place", async () => {
  const { runNextJob } = await import("../src/processing/jobs.js");
  await account("admin");
  await account("contributor");
  const admin = await login("admin");
  const contributor = await login("contributor");
  const { offering: o, code } = await offering();
  const created = await upload(
    admin,
    "admin",
    o._id,
    await samplePdf("Q1"),
    "published",
  );
  while (await runNextJob());
  assert.equal(
    (await contributor.agent.get("/api/admin/settings/watermark")).status,
    403,
  );
  const current = (await admin.agent.get("/api/admin/settings/watermark")).body
    .data;
  const bad = await admin.agent
    .put("/api/admin/settings/watermark")
    .set("X-CSRF-Token", admin.csrf)
    .send({ ...current.settings, template: "₹ {subjectCode}" });
  assert.equal(bad.status, 400);
  const saved = await admin.agent
    .put("/api/admin/settings/watermark")
    .set("X-CSRF-Token", admin.csrf)
    .send({
      ...current.settings,
      template: "{subjectCode} BUIT",
      tiled: false,
    });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.revision, current.revision + 1);
  const apply = (body: object) =>
    admin.agent
      .post("/api/admin/watermark/apply")
      .set("X-CSRF-Token", admin.csrf)
      .send(body);
  assert.equal(
    (await apply({ scope: "all", dryRun: true })).body.data.count,
    1,
  );
  const queued = (await apply({ scope: "all" })).body.data;
  assert.equal(queued.queued, 1);
  // Still public while re-marking: the previous watermarked copy keeps serving.
  assert.equal(
    (await request(app).get(`/api/papers/${created.body.data._id}/preview`))
      .status,
    302,
  );
  while (await runNextJob());
  const pages = await pageTexts(await publicPdf(created.body.data._id));
  assert.match(pages[0], new RegExp(`${code} BUIT`));
  assert.doesNotMatch(pages[0], /Ajeet Soni/);
  const summary = await admin.agent.get(
    `/api/admin/jobs/summary?batch=${queued.batch}`,
  );
  assert.deepEqual(summary.body.data.counts, { done: 1 });
  assert.equal(
    (await apply({ scope: "all", dryRun: true })).body.data.count,
    0,
  );
});

test("a job abandoned by a stopped instance is picked up again after its lease", async () => {
  const { runNextJob } = await import("../src/processing/jobs.js");
  const { savePdf } = await import("../src/storage/index.js");
  const asset = await savePdf({
    buffer: await samplePdf("Orphan"),
    mimetype: "application/pdf",
    originalname: "orphan.pdf",
  });
  const paper = await Paper.create({
    title: "Orphan",
    slug: "orphan",
    status: "published",
    asset: asset._id,
    files: { original: asset._id },
    watermark: { status: "running", hold: true },
  });
  await ProcessingJob.create({
    type: "watermark",
    contentType: "papers",
    content: paper._id,
    status: "running",
    attempts: 1,
    leaseUntil: new Date(Date.now() - 1000),
  });
  assert.equal(await runNextJob(), true);
  const item: any = await Paper.findById(paper._id).lean();
  assert.equal(item.watermark.status, "done");
  assert.equal(item.watermark.hold, false);
});

const meta = {
  pages: 3,
  sourcePages: 2,
  split: [2],
  enhanced: [1],
  preset: "grayscale",
  mode: "needed",
};

test("a contributor can upload a processed version and choose it; originals stay private", async () => {
  const { runNextJob } = await import("../src/processing/jobs.js");
  await account("contributor");
  await account("admin");
  const contributor = await login("contributor");
  const admin = await login("admin");
  const { offering: o, code } = await offering();
  const original = await samplePdf("Original scan");
  const processed = await samplePdf("Cleaned scan");
  const created = await contributor.agent
    .post("/api/contributor/papers")
    .set("X-CSRF-Token", contributor.csrf)
    .field(
      "metadata",
      JSON.stringify({
        title: "Processed fixture",
        offerings: [String(o._id)],
        useVersion: "processed",
        processedMeta: meta,
      }),
    )
    .attach("file", original, {
      filename: "o.pdf",
      contentType: "application/pdf",
    })
    .attach("processed", processed, {
      filename: "p.pdf",
      contentType: "application/pdf",
    });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data._id;
  assert.equal(created.body.data.activeVersion, "processed");
  while (await runNextJob());
  // The owner and admins can read both versions; the public and others cannot.
  for (const version of ["original", "processed"]) {
    const own = await contributor.agent
      .get(`/api/contributor/papers/${id}/source/${version}`)
      .buffer(true);
    assert.equal(own.status, 200);
    assert.equal(own.headers["content-type"], "application/pdf");
  }
  assert.equal(
    (await request(app).get(`/api/contributor/papers/${id}/source/original`))
      .status,
    401,
  );
  assert.equal(
    (await admin.agent.get(`/api/admin/papers/${id}/source/original`)).status,
    200,
  );
  assert.equal(
    (await admin.agent.get(`/api/admin/papers/${id}/source/other`)).status,
    400,
  );
  // Approve, then the public file is the watermarked processed version.
  await admin.agent
    .post(`/api/admin/papers/${id}/approve`)
    .set("X-CSRF-Token", admin.csrf)
    .send({});
  let pages = await pageTexts(await publicPdf(id));
  assert.match(pages[0], /Cleaned scan/);
  assert.match(pages[0], new RegExp(`${code} \| Ajeet Soni`));
  // Admin reverts to the original: published stays public meanwhile, then swaps.
  const revert = await admin.agent
    .post(`/api/admin/papers/${id}/activate`)
    .set("X-CSRF-Token", admin.csrf)
    .send({ version: "original" });
  assert.equal(revert.status, 200);
  assert.equal(
    (await request(app).get(`/api/papers/${id}/preview`)).status,
    302,
  );
  while (await runNextJob());
  pages = await pageTexts(await publicPdf(id));
  assert.match(pages[0], /Original scan/);
  // Switching back reuses the cached watermarked copy.
  await admin.agent
    .post(`/api/admin/papers/${id}/activate`)
    .set("X-CSRF-Token", admin.csrf)
    .send({ version: "processed" });
  const before = await FileAsset.countDocuments();
  while (await runNextJob());
  assert.equal(await FileAsset.countDocuments(), before);
  assert.match((await pageTexts(await publicPdf(id)))[0], /Cleaned scan/);
});

test("processed uploads are validated and limited to the owner's editable items", async () => {
  await account("contributor");
  await account("admin");
  const contributor = await login("contributor");
  const admin = await login("admin");
  const { offering: o } = await offering();
  const created = await upload(
    admin,
    "admin",
    o._id,
    await samplePdf("Admin item"),
    "published",
  );
  const id = created.body.data._id;
  const send = (who: any, role: string, body: object) =>
    who.agent
      .post(`/api/${role}/papers/${id}/processed`)
      .set("X-CSRF-Token", who.csrf)
      .field("metadata", JSON.stringify(body))
      .attach("processed", Buffer.from("not a pdf"), {
        filename: "p.pdf",
        contentType: "application/pdf",
      });
  assert.equal(
    (await send(contributor, "contributor", { processedMeta: meta })).status,
    404,
  );
  assert.equal(
    (await send(admin, "admin", { processedMeta: { pages: 0 } })).status,
    400,
  );
  const good = await admin.agent
    .post(`/api/admin/papers/${id}/processed`)
    .set("X-CSRF-Token", admin.csrf)
    .field("metadata", JSON.stringify({ processedMeta: meta, activate: false }))
    .attach("processed", await samplePdf("Admin processed"), {
      filename: "p.pdf",
      contentType: "application/pdf",
    });
  assert.equal(good.status, 200);
  assert.equal(good.body.data.activeVersion, "original");
  const status = (await admin.agent.get(`/api/admin/papers/${id}/processing`))
    .body.data;
  assert.equal(status.hasProcessed, true);
  assert.equal(status.processedMeta.split[0], 2);
});

test("missing thumbnail objects return 404 and the repair job recreates them", async () => {
  const { runNextJob } = await import("../src/processing/jobs.js");
  const { savePdf, storage } = await import("../src/storage/index.js");
  await account("admin");
  const admin = await login("admin");
  const asset: any = await savePdf({
    buffer: await samplePdf("Thumb fixture"),
    mimetype: "application/pdf",
    originalname: "t.pdf",
  });
  assert.ok(asset.thumbnailKey);
  const paper = await Paper.create({
    title: "Thumb",
    slug: "thumb",
    status: "published",
    asset: asset._id,
  });
  await storage.delete(asset.thumbnailKey);
  assert.equal(
    (await request(app).get(`/api/papers/${paper._id}/thumbnail`)).status,
    404,
  );
  assert.equal(
    (await FileAsset.findById(asset._id).lean<any>()).thumbnailKey,
    undefined,
  );
  const repair = (dryRun: boolean) =>
    admin.agent
      .post("/api/admin/thumbnails/repair")
      .set("X-CSRF-Token", admin.csrf)
      .send({ dryRun });
  assert.equal((await repair(true)).body.data.count, 1);
  assert.equal((await repair(false)).body.data.queued, 1);
  while (await runNextJob());
  assert.equal(
    (await request(app).get(`/api/papers/${paper._id}/thumbnail`)).status,
    200,
  );
  assert.equal((await repair(true)).body.data.count, 0);
});

test("students can request a contributor account; admins approve or reject it", async () => {
  const { ContributorRequest } = await import("../src/modules/models.js");
  await ContributorRequest.deleteMany({});
  await account("admin");
  await account("contributor");
  const admin = await login("admin");
  const contributor = await login("contributor");
  const form = {
    name: "Riya Sharma",
    email: "Riya@Example.test",
    phone: "+91 98765 43210",
    branch: "CSE",
    semester: 3,
    message: "I have 2023 and 2024 end-semester papers for CSE semester 3.",
    consent: true,
  };
  const send = (body: object) =>
    request(app).post("/api/contributor-requests").send(body);
  assert.equal((await send({ ...form, consent: false })).status, 400);
  assert.equal((await send({ ...form, message: "too short" })).status, 400);
  assert.equal((await send(form)).status, 201);
  // A second request from the same email updates the open one.
  assert.equal((await send({ ...form, semester: 4 })).status, 201);
  // Bots filling the hidden field get the same answer but nothing is stored.
  assert.equal(
    (await send({ ...form, email: "bot@example.test", website: "x" })).status,
    201,
  );
  // An existing account gets the same public answer (no account probing).
  const existing = await send({ ...form, email: "contributor@example.test" });
  assert.equal(existing.status, 201);
  assert.deepEqual(existing.body.data, { received: true });

  assert.equal(
    (await contributor.agent.get("/api/admin/contributor-requests")).status,
    403,
  );
  assert.equal(
    (await request(app).get("/api/admin/contributor-requests")).status,
    401,
  );
  const list = (await admin.agent.get("/api/admin/contributor-requests")).body
    .data;
  assert.equal(list.length, 2);
  const riya = list.find((r: any) => r.email === "riya@example.test");
  assert.equal(riya.semester, 4);
  const taken = list.find((r: any) => r.email === "contributor@example.test");
  assert.equal(taken.existingAccount, true);

  const approved = await admin.agent
    .post(`/api/admin/contributor-requests/${riya._id}/approve`)
    .set("X-CSRF-Token", admin.csrf)
    .send({});
  assert.equal(approved.status, 200);
  const password = approved.body.data.temporaryPassword;
  assert.ok(password.length >= 12);
  const user: any = await User.findOne({ email: "riya@example.test" }).lean();
  assert.equal(user.role, "contributor");
  assert.equal(user.mustChangePassword, true);
  const fresh = request.agent(app);
  const csrf = (await fresh.get("/api/auth/csrf")).body.data.token;
  const signIn = await fresh
    .post("/api/auth/login")
    .set("X-CSRF-Token", csrf)
    .send({ email: "riya@example.test", password });
  assert.equal(signIn.status, 200);
  assert.equal(
    (
      await admin.agent
        .post(`/api/admin/contributor-requests/${riya._id}/approve`)
        .set("X-CSRF-Token", admin.csrf)
        .send({})
    ).status,
    404,
  );
  const conflict = await admin.agent
    .post(`/api/admin/contributor-requests/${taken._id}/approve`)
    .set("X-CSRF-Token", admin.csrf)
    .send({});
  assert.equal(conflict.status, 409);
  const rejected = await admin.agent
    .post(`/api/admin/contributor-requests/${taken._id}/reject`)
    .set("X-CSRF-Token", admin.csrf)
    .send({ note: "Already has an account" });
  assert.equal(rejected.body.data.status, "rejected");
  assert.equal(
    (await admin.agent.get("/api/admin/contributor-requests")).body.data.length,
    0,
  );
});

test("standard B.Tech setup adds every branch subject once, renaming and merging first-year duplicates", async () => {
  const models = await import("../src/modules/models.js");
  for (const m of [
    "University",
    "Program",
    "Branch",
    "Semester",
    "Subject",
    "SubjectOffering",
  ])
    await (models as any)[m].deleteMany({});
  const { University, Program, Branch, Semester, Subject, SubjectOffering } =
    models;
  await account("admin");
  const admin = await login("admin");
  const uni = await University.create({ name: "BU", slug: "bu" });
  const program = await Program.create({
    name: "B.Tech",
    slug: "btech",
    university: uni._id,
  });
  const cse = await Branch.create({
    name: "Computer Science",
    slug: "cse",
    code: "CSE",
    program: program._id,
  });
  const it = await Branch.create({
    name: "IT",
    slug: "it",
    code: "IT",
    program: program._id,
  });
  const sem1 = await Semester.create({
    name: "Semester 1",
    slug: "sem-1",
    number: 1,
    program: program._id,
  });
  const cse101 = await Subject.create({
    name: "Engineering Mathematics-I",
    slug: "cse-101",
    code: "CSE-101",
  });
  const it101 = await Subject.create({
    name: "Maths I",
    slug: "it-101",
    code: "IT-101",
  });
  const cseOffering = await SubjectOffering.create({
    subject: cse101._id,
    branch: cse._id,
    semester: sem1._id,
    program: program._id,
  });
  const itOffering = await SubjectOffering.create({
    subject: it101._id,
    branch: it._id,
    semester: sem1._id,
    program: program._id,
  });
  const paper = await Paper.create({
    title: "IT maths",
    slug: "it-maths",
    status: "published",
    offerings: [itOffering._id],
  });
  const setup = (dryRun: boolean) =>
    admin.agent
      .post("/api/admin/taxonomy/standard-setup")
      .set("X-CSRF-Token", admin.csrf)
      .send({ dryRun });
  const preview = (await setup(true)).body.data;
  assert.deepEqual(preview.branches, ["ECE", "ME", "EE", "CE"]);
  assert.deepEqual(preview.semesters, [2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(preview.renamed, [{ from: "CSE-101", to: "BE-101" }]);
  assert.deepEqual(preview.merged, [{ from: "IT-101", to: "BE-101" }]);
  assert.equal(preview.subjects.length, 9 + 180);
  assert.equal(await Subject.countDocuments(), 2, "dry run writes nothing");

  const applied = (await setup(false)).body.data;
  assert.equal(applied.offerings, preview.offerings);
  const be101: any = await Subject.findOne({ code: "BE-101" }).lean();
  assert.equal(be101.slug, "cse-101", "old URLs keep working");
  assert.ok(be101.aliases.includes("CSE-101"));
  assert.equal((await Subject.findById(it101._id).lean<any>()).active, false);
  assert.equal(await SubjectOffering.countDocuments({ subject: be101._id }), 6);
  assert.equal(await SubjectOffering.countDocuments(), 60 + 180);
  const moved: any = await Paper.findById(paper._id).lean();
  const target: any = await SubjectOffering.findById(moved.offerings[0]).lean();
  assert.equal(String(target.subject), String(be101._id));
  assert.equal(String(target.branch), String(it._id));
  assert.ok(await SubjectOffering.exists({ _id: cseOffering._id }));
  assert.ok(await Subject.exists({ code: "EE-805" }));
  assert.equal(
    (await Subject.findOne({ code: "BE-203" }).lean<any>()).name,
    "Fundamentals of Computer Programming",
  );
  // First-year papers now show up in every branch.
  assert.equal(applied.shared, 1);
  assert.equal(moved.offerings.length, 6);
  const { offering: other } = {
    offering: await SubjectOffering.findOne({
      subject: be101._id,
      branch: { $ne: it._id },
    }),
  };
  const fresh = await admin.agent
    .post("/api/admin/papers")
    .set("X-CSRF-Token", admin.csrf)
    .field(
      "metadata",
      JSON.stringify({ title: "BE-101 2025", offerings: [String(other!._id)] }),
    )
    .attach("file", await samplePdf("BE 101 paper"), {
      filename: "b.pdf",
      contentType: "application/pdf",
    });
  assert.equal(fresh.status, 201);
  assert.equal(fresh.body.data.offerings.length, 6);
  const cse301: any = await Subject.findOne({ code: "CSE-301" });
  const notCommon = await SubjectOffering.findOne({
    subject: cse301._id,
  }).populate("subject");
  const single = await admin.agent
    .post("/api/admin/papers")
    .set("X-CSRF-Token", admin.csrf)
    .field(
      "metadata",
      JSON.stringify({
        title: "Branch only",
        offerings: [String(notCommon!._id)],
      }),
    )
    .attach("file", await samplePdf("Branch paper"), {
      filename: "c.pdf",
      contentType: "application/pdf",
    });
  assert.equal(
    single.body.data.offerings.length,
    1,
    (notCommon as any).subject.code,
  );
  const again = (await setup(true)).body.data;
  assert.deepEqual(
    [
      again.branches.length,
      again.semesters.length,
      again.subjects.length,
      again.renamed.length,
      again.merged.length,
      again.offerings,
      again.shared,
    ],
    [0, 0, 0, 0, 0, 0, 0],
  );
});

test("contributors choose a public name and photo or stay anonymous", async () => {
  const sharp = (await import("sharp")).default;
  await account("contributor");
  await account("admin");
  const contributor = await login("contributor");
  const admin = await login("admin");
  const me: any = await User.findOne({ email: "contributor@example.test" });
  await Paper.create({
    title: "Shared paper",
    slug: "shared-paper",
    status: "published",
    author: me._id,
    publishedAt: new Date(),
  });
  assert.equal((await admin.agent.get("/api/contributor/profile")).status, 403);
  const profile = (await contributor.agent.get("/api/contributor/profile")).body
    .data;
  assert.equal(profile.visibility, "public");
  assert.equal(profile.published, 1);
  const save = (body: object) =>
    contributor.agent
      .patch("/api/contributor/profile")
      .set("X-CSRF-Token", contributor.csrf)
      .send(body);
  assert.equal(
    (await save({ visibility: "public", displayName: "R" })).status,
    400,
  );
  assert.equal(
    (
      await save({
        visibility: "public",
        displayName: "Riya S.",
        bio: "CSE 3rd sem",
      })
    ).status,
    200,
  );
  const png = await sharp({
    create: { width: 600, height: 400, channels: 3, background: "#3366cc" },
  })
    .png()
    .toBuffer();
  const uploaded = await contributor.agent
    .post("/api/contributor/profile/photo")
    .set("X-CSRF-Token", contributor.csrf)
    .attach("photo", png, { filename: "me.png", contentType: "image/png" });
  assert.equal(uploaded.status, 200);
  const photo = uploaded.body.data.photo;
  const avatar = await request(app).get(`/api${photo}`);
  assert.equal(avatar.status, 200);
  assert.equal(avatar.headers["content-type"], "image/webp");
  const bad = await contributor.agent
    .post("/api/contributor/profile/photo")
    .set("X-CSRF-Token", contributor.csrf)
    .attach("photo", Buffer.from("not an image"), {
      filename: "x.png",
      contentType: "image/png",
    });
  assert.equal(bad.status, 400);
  let board = (await request(app).get("/api/contributors")).body.data;
  assert.equal(board[0].name, "Riya S.");
  assert.equal(board[0].photo, photo);
  assert.equal(board[0].bio, "CSE 3rd sem");
  assert.equal(
    (await request(app).get("/api/papers/shared-paper")).body.data.author.name,
    "Riya S.",
  );

  assert.equal((await save({ visibility: "anonymous" })).status, 200);
  board = (await request(app).get("/api/contributors")).body.data;
  assert.deepEqual(
    [board[0].name, board[0].photo, board[0].bio, board[0].anonymous],
    ["Anonymous contributor", null, null, true],
  );
  assert.equal((await request(app).get(`/api${photo}`)).status, 404);
  assert.equal(
    (await request(app).get("/api/papers/shared-paper")).body.data.author.name,
    "Anonymous contributor",
  );
  assert.equal(
    JSON.stringify(board).includes("contributor@example.test"),
    false,
  );
  // Admins still see the real account.
  const contributors = (await admin.agent.get("/api/admin/contributors")).body
    .data;
  assert.equal(contributors[0].email, "contributor@example.test");
});

test("search finds papers by branch code or name without loose code matches", async () => {
  const models = await import("../src/modules/models.js");
  for (const m of [
    "University",
    "Program",
    "Branch",
    "Semester",
    "Subject",
    "SubjectOffering",
  ])
    await (models as any)[m].deleteMany({});
  const { University, Program, Branch, Semester, Subject, SubjectOffering } =
    models;
  const uni = await University.create({ name: "BU", slug: "bu" });
  const program = await Program.create({
    name: "B.Tech",
    slug: "btech",
    university: uni._id,
  });
  const ece = await Branch.create({
    name: "Electronics and Communications Engineering",
    slug: "ece",
    code: "ECE",
    program: program._id,
  });
  const cse = await Branch.create({
    name: "Computer Science and Engineering",
    slug: "cse",
    code: "CSE",
    program: program._id,
  });
  const sem = await Semester.create({
    name: "Semester 1",
    slug: "sem-1",
    number: 1,
    program: program._id,
  });
  const subject = await Subject.create({
    name: "Engineering Chemistry",
    slug: "be-102",
    code: "BE-102",
  });
  const [onEce, onCse] = await SubjectOffering.create([
    {
      subject: subject._id,
      branch: ece._id,
      semester: sem._id,
      program: program._id,
    },
    {
      subject: subject._id,
      branch: cse._id,
      semester: sem._id,
      program: program._id,
    },
  ]);
  await Paper.create([
    {
      title: "Chemistry 2024",
      slug: "chem-ece",
      status: "published",
      offerings: [onEce._id],
    },
    {
      title: "Chemistry 2023",
      slug: "chem-cse",
      status: "published",
      offerings: [onCse._id],
    },
  ]);
  const total = async (q: string) =>
    (await request(app).get(`/api/papers?q=${encodeURIComponent(q)}`)).body.meta
      .total;
  assert.equal(await total("ECE"), 1);
  assert.equal(await total("ece"), 1);
  assert.equal(await total("electronics"), 1);
  assert.equal(await total("CE"), 0, "short codes match exactly");
  assert.equal(await total("chemistry"), 2);
  const suggestions = (await request(app).get("/api/search/suggestions?q=ECE"))
    .body.data;
  assert.equal(suggestions[0].code, "ECE");
  assert.match(suggestions[0].name, /Electronics/);
});
test("the sweep queues covers for imported PDFs that never got one, once", async () => {
  const { queueMissingThumbnails, runNextJob } =
    await import("../src/processing/jobs.js");
  const { savePdf } = await import("../src/storage/index.js");
  const asset: any = await savePdf(
    {
      buffer: await samplePdf("Imported without a cover"),
      mimetype: "application/pdf",
      originalname: "imported.pdf",
    },
    { thumbnail: false },
  );
  assert.equal(asset.thumbnailKey, undefined);
  const paper = await Paper.create({
    title: "Imported",
    slug: "imported",
    status: "published",
    asset: asset._id,
  });
  await Note.create({
    title: "Typed note",
    slug: "typed-note",
    status: "published",
    format: "markdown",
    markdown: "# Hi",
  });
  assert.equal(await queueMissingThumbnails(), 1);
  assert.equal(await queueMissingThumbnails(), 0);
  while (await runNextJob());
  assert.ok((await FileAsset.findById(asset._id).lean<any>()).thumbnailKey);
  assert.equal(
    (await request(app).get(`/api/papers/${paper._id}/thumbnail`)).status,
    200,
  );
  assert.equal(await queueMissingThumbnails(), 0);
});
test("the sweep re-renders covers made by an older renderer", async () => {
  const { queueMissingThumbnails, runNextJob } =
    await import("../src/processing/jobs.js");
  const { THUMBNAIL_VERSION } = await import("../src/storage/thumbnail.js");
  const { savePdf, storage } = await import("../src/storage/index.js");
  const asset: any = await savePdf(
    {
      buffer: await samplePdf("Old low-resolution cover"),
      mimetype: "application/pdf",
      originalname: "old-cover.pdf",
    },
    { thumbnail: false },
  );
  // A cover from before versioning: a key but no version.
  await storage.put(
    "thumbnails/old-cover.webp",
    Buffer.from("old"),
    "image/webp",
    true,
  );
  await FileAsset.updateOne(
    { _id: asset._id },
    { $set: { thumbnailKey: "thumbnails/old-cover.webp" } },
  );
  const copy = await FileAsset.create({
    key: "watermarked/old-cover-copy.pdf",
    hash: "old-cover-copy",
    thumbnailKey: "thumbnails/old-cover.webp",
  });
  await Paper.create({
    title: "Old cover",
    slug: "old-cover",
    status: "published",
    asset: asset._id,
  });
  assert.equal(await queueMissingThumbnails(), 1);
  while (await runNextJob());
  const updated = await FileAsset.findById(asset._id).lean<any>();
  assert.equal(updated.thumbnailVersion, THUMBNAIL_VERSION);
  assert.notEqual(updated.thumbnailKey, "thumbnails/old-cover.webp");
  // Copies that shared the old cover follow it to the new one.
  assert.equal(
    (await FileAsset.findById(copy._id).lean<any>()).thumbnailKey,
    updated.thumbnailKey,
  );
  assert.equal(await queueMissingThumbnails(), 0);
});

test("papers processed before the site link existed are re-run automatically, once", async () => {
  const { runNextJob, queueOutdatedWatermarks, WATERMARK_FORMAT } =
    await import("../src/processing/jobs.js");
  await account("admin");
  const admin = await login("admin");
  const { offering: o } = await offering();
  const created = await upload(
    admin,
    "admin",
    o._id,
    await samplePdf("Question 1"),
    "published",
  );
  while (await runNextJob());
  const id = created.body.data._id;
  const { FileAsset } = await import("../src/modules/models.js");
  const before: any = await Paper.findById(id).lean();
  // Make it look like an item watermarked by the old pipeline whose public copy lost
  // its cover (what happened to papers re-run for the site link).
  await Paper.updateOne({ _id: id }, { $unset: { "watermark.format": "" } });
  await FileAsset.updateOne(
    { _id: before.asset },
    { $unset: { thumbnailKey: "", thumbnailVersion: "" } },
  );
  assert.equal(await queueOutdatedWatermarks(), 1);
  while (await runNextJob());
  const item: any = await Paper.findById(id).lean();
  assert.equal(item.watermark.status, "done");
  assert.equal(item.watermark.format, WATERMARK_FORMAT);
  const pages = await pageTexts(await publicPdf(String(id)));
  assert.match(pages[0], /BUIT Papers .*\| localhost:5173/);
  assert.equal(await queueOutdatedWatermarks(), 0, "nothing left to redo");
  // The re-run must leave the public file with a cover, served cacheably.
  const asset: any = await FileAsset.findById(item.asset).lean();
  assert.ok(asset.thumbnailKey, "re-processed file keeps a cover");
  const cover = await request(app).get(`/api/papers/${id}/thumbnail`);
  assert.equal(cover.status, 200);
  assert.match(cover.headers["cache-control"], /^public, max-age=/);
});
