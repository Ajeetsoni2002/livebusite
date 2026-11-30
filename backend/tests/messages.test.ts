import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcrypt";
import request from "supertest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { User, Message, AuditLog } from "../src/modules/models.js";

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
  for (const model of [User, Message, AuditLog])
    await (model as any).deleteMany({});
});

async function account(email: string, role: string, name = email) {
  return User.create({
    email,
    name,
    role,
    mustChangePassword: false,
    passwordHash: await bcrypt.hash("TestPassword!12345", 12),
  });
}
async function login(email: string) {
  const agent = request.agent(app);
  const csrf = (await agent.get("/api/auth/csrf")).body.data.token;
  const response = await agent
    .post("/api/auth/login")
    .set("X-CSRF-Token", csrf)
    .send({ email, password: "TestPassword!12345" });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return { agent, csrf };
}
async function pdf(text: string) {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]).drawText(text, { x: 20, y: 250, size: 14 });
  return Buffer.from(await doc.save());
}
function send(
  who: { agent: any; csrf: string },
  path: string,
  body: string,
  files: { name: string; bytes: Buffer; type: string }[] = [],
  important?: boolean,
) {
  let req = who.agent
    .post(path)
    .set("X-CSRF-Token", who.csrf)
    .field("body", body);
  if (important !== undefined) req = req.field("important", String(important));
  for (const file of files)
    req = req.attach("files", file.bytes, {
      filename: file.name,
      contentType: file.type,
    });
  return req;
}

test("an admin messages a contributor; important ones pop up until read; both sides attach files", async () => {
  await account("admin@example.test", "admin", "The Admin");
  const asha = await account("asha@example.test", "contributor", "Asha");
  await account("bela@example.test", "contributor", "Bela");
  const admin = await login("admin@example.test");
  const contributor = await login("asha@example.test");
  const other = await login("bela@example.test");

  // Nothing yet: no popup, no unread.
  let alerts = await contributor.agent.get("/api/contributor/messages/alerts");
  assert.deepEqual(alerts.body.data, { alerts: [], unread: 0 });

  const brief = await pdf("Please rescan page 3");
  const sent = await send(
    admin,
    `/api/admin/messages/${asha._id}`,
    "Your BE-203 scan is missing page 3.\nPlease upload it again.",
    [{ name: "page 3 (sample).pdf", bytes: brief, type: "application/pdf" }],
    true,
  );
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(sent.body.data.message.important, true);
  assert.equal(sent.body.data.message.attachments.length, 1);
  // Names are made safe for the download header, as for uploads.
  assert.equal(
    sent.body.data.message.attachments[0].name,
    "page 3 _sample_.pdf",
  );
  const plain = await send(
    admin,
    `/api/admin/messages/${asha._id}`,
    "Also, thanks for the ECE papers.",
  );
  assert.equal(plain.status, 201);
  assert.equal(plain.body.data.message.important, false);

  // The contributor sees the important one in the popup and two unread in all.
  alerts = await contributor.agent.get("/api/contributor/messages/alerts");
  assert.equal(alerts.status, 200);
  assert.equal(alerts.body.data.unread, 2);
  assert.equal(alerts.body.data.alerts.length, 1);
  const alert = alerts.body.data.alerts[0];
  assert.match(alert.body, /missing page 3/);
  assert.equal(alert.sender.name, "The Admin");
  const attachment = alert.attachments[0];
  const unread = await contributor.agent.get(
    "/api/contributor/messages/unread",
  );
  assert.equal(unread.body.data.unread, 2);

  // Only the two parties can download the file.
  const download = await contributor.agent
    .get(`/api/contributor/messages/attachments/${attachment._id}`)
    .buffer(true);
  assert.equal(download.status, 200);
  assert.equal(download.headers["content-type"], "application/pdf");
  assert.match(download.headers["content-disposition"], /attachment/);
  assert.equal(download.body.length, brief.length);
  const stranger = await other.agent.get(
    `/api/contributor/messages/attachments/${attachment._id}`,
  );
  assert.equal(stranger.status, 404);
  const byAdmin = await admin.agent
    .get(`/api/admin/messages/attachments/${attachment._id}`)
    .buffer(true);
  assert.equal(byAdmin.status, 200);
  // Another contributor's popup stays empty.
  const others = await other.agent.get("/api/contributor/messages/alerts");
  assert.deepEqual(others.body.data, { alerts: [], unread: 0 });

  // Reading one message from the popup clears it; the other stays unread.
  const read = await contributor.agent
    .post("/api/contributor/messages/read")
    .set("X-CSRF-Token", contributor.csrf)
    .send({ id: alert._id });
  assert.equal(read.status, 200);
  assert.equal(read.body.data.read, 1);
  alerts = await contributor.agent.get("/api/contributor/messages/alerts");
  assert.equal(alerts.body.data.alerts.length, 0);
  assert.equal(alerts.body.data.unread, 1);

  // The contributor replies with a file; the admin sees it as unread.
  const reply = await send(
    contributor,
    "/api/contributor/messages",
    "Here is page 3.",
    [
      {
        name: "page3.pdf",
        bytes: await pdf("Page 3"),
        type: "application/pdf",
      },
    ],
  );
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  assert.equal(reply.body.data.message.fromAdmin, false);
  const adminUnread = await admin.agent.get("/api/admin/messages/unread");
  assert.equal(adminUnread.body.data.unread, 1);
  const list = await admin.agent.get("/api/admin/messages");
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].contributor.name, "Asha");
  assert.equal(list.body.data[0].unread, 1);
  assert.equal(list.body.data[0].total, 3);
  assert.equal(list.body.data[0].last.body, "Here is page 3.");

  // Opening the conversation marks the reply read, for either side.
  const thread = await admin.agent.get(`/api/admin/messages/${asha._id}`);
  assert.equal(thread.status, 200);
  assert.equal(thread.body.data.contributor.email, "asha@example.test");
  assert.deepEqual(
    thread.body.data.messages.map((m: any) => m.fromAdmin),
    [true, true, false],
  );
  assert.equal(
    (await admin.agent.get("/api/admin/messages/unread")).body.data.unread,
    0,
  );
  const own = await contributor.agent.get("/api/contributor/messages");
  assert.equal(own.body.data.messages.length, 3);
  assert.equal(
    (await contributor.agent.get("/api/contributor/messages/unread")).body.data
      .unread,
    0,
  );
  const replyFile = own.body.data.messages[2].attachments[0];
  const fetched = await admin.agent
    .get(`/api/admin/messages/attachments/${replyFile._id}`)
    .buffer(true);
  assert.equal(fetched.status, 200);

  // Both directions are in the audit log.
  const actions = (await AuditLog.find().lean()).map((a: any) => a.action);
  assert.ok(actions.includes("message-sent"));
  assert.ok(actions.includes("message-reply"));
});

test("messages are validated: a body is required, only safe file types are kept, contributors cannot message each other", async () => {
  await account("admin@example.test", "admin");
  const asha = await account("asha@example.test", "contributor", "Asha");
  const admin = await login("admin@example.test");
  const contributor = await login("asha@example.test");

  const empty = await send(admin, `/api/admin/messages/${asha._id}`, "   ");
  assert.equal(empty.status, 400);
  const unknown = await send(
    admin,
    `/api/admin/messages/${new mongoose.Types.ObjectId()}`,
    "Hello?",
  );
  assert.equal(unknown.status, 404);
  const script = await send(
    admin,
    `/api/admin/messages/${asha._id}`,
    "Run this",
    [
      {
        name: "tool.exe",
        bytes: Buffer.from("MZ..."),
        type: "application/pdf",
      },
    ],
  );
  assert.equal(script.status, 400);
  assert.match(script.body.error.message, /not an accepted file type/);
  // A PDF by name only is refused by its bytes.
  const fake = await send(admin, `/api/admin/messages/${asha._id}`, "Look", [
    { name: "notes.pdf", bytes: Buffer.from("hello"), type: "application/pdf" },
  ]);
  assert.equal(fake.status, 400);
  assert.match(fake.body.error.message, /does not look like a PDF/);
  assert.equal(await Message.countDocuments(), 0);
  // Plain text has no signature and is accepted as is.
  const note = await send(admin, `/api/admin/messages/${asha._id}`, "List", [
    {
      name: "todo.txt",
      bytes: Buffer.from("1. rescan\n2. rename"),
      type: "text/plain",
    },
  ]);
  assert.equal(note.status, 201, JSON.stringify(note.body));
  assert.equal(note.body.data.message.attachments[0].mime, "text/plain");
  // Contributors only ever write in their own conversation.
  const sideways = await contributor.agent
    .post(`/api/contributor/messages/${asha._id}`)
    .set("X-CSRF-Token", contributor.csrf)
    .field("body", "psst");
  assert.equal(sideways.status, 404);
  const admins = await contributor.agent.get("/api/admin/messages");
  assert.equal(admins.status, 403);
});
