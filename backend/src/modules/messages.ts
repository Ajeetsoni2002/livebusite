import { Router, type NextFunction, type Response } from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { z } from "zod";
import { fileTypeFromBuffer } from "file-type";
import { config } from "../config.js";
import { HttpError, identifier, ok } from "../lib/http.js";
import { safeFilename, storage } from "../storage/index.js";
import { Message, User } from "./models.js";
import { audit, AuthRequest } from "./auth.js";
import { notifyMessage, notifyReply } from "./notifications.js";

/*
 * Direct messages between the admin and one contributor. Every contributor has one
 * conversation, which every admin can read and write. A message the admin marks
 * important is shown to the contributor in a popup the next time they open the site,
 * until they have read it. Either side can attach files; attachments are private and
 * served only to the two parties.
 */
const MAX_FILES = 5;
const MAX_BODY = 5000;
const ATTACHMENT_PREFIX = "messages/";
// Documents, images and archives; nothing that a browser would run.
const allowedTypes: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/plain",
};
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.maxUploadBytes,
    files: MAX_FILES,
    fields: 2,
    fieldSize: MAX_BODY * 4,
  },
  fileFilter: (_req, file, cb) => {
    const ext = extname(file.originalname).slice(1).toLowerCase();
    if (allowedTypes[ext]) cb(null, true);
    else
      cb(
        new HttpError(
          400,
          `"${file.originalname}" is not an accepted file type. Send PDFs, images, Office documents, text or ZIP files.`,
        ),
      );
  },
});
const bodyInput = z.object({
  body: z.string().trim().min(1, "Write a message.").max(MAX_BODY),
  important: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true")
    .default(false),
});
const threadFields =
  "sender fromAdmin body important attachments readAt createdAt";

type Stored = { key: string; name: string; size: number; mime: string };
/** Stores the uploaded files privately and describes them for the message. */
async function storeAttachments(
  files: Express.Multer.File[],
): Promise<Stored[]> {
  const stored: Stored[] = [];
  try {
    for (const file of files) {
      const ext = extname(file.originalname).slice(1).toLowerCase();
      // Binary formats must really be what their name says; text files have no signature.
      const sniffed = await fileTypeFromBuffer(file.buffer);
      const textual = ["txt", "csv", "md"].includes(ext);
      if (
        !textual &&
        (!sniffed || !Object.values(allowedTypes).includes(sniffed.mime))
      )
        throw new HttpError(
          400,
          `"${file.originalname}" does not look like a ${ext.toUpperCase()} file.`,
        );
      const key = `${ATTACHMENT_PREFIX}${randomUUID()}.${ext}`;
      const mime = textual ? allowedTypes[ext] : sniffed!.mime;
      await storage.put(key, file.buffer, mime);
      stored.push({
        key,
        name: safeFilename(file.originalname),
        size: file.size,
        mime,
      });
    }
    return stored;
  } catch (error) {
    await Promise.all(stored.map((s) => storage.delete(s.key).catch(() => {})));
    throw error;
  }
}

/** Streams one attachment as a download; `filter` limits which messages the caller may read. */
async function sendAttachment(
  attachmentId: unknown,
  filter: object,
  res: Response,
  next: NextFunction,
) {
  const message: any = await Message.findOne({
    "attachments._id": identifier(attachmentId),
    ...filter,
  })
    .select("attachments")
    .lean();
  const file = message?.attachments.find(
    (a: any) => String(a._id) === String(attachmentId),
  );
  if (!file || !String(file.key).startsWith(ATTACHMENT_PREFIX))
    throw new HttpError(404, "Attachment not found");
  const object = await storage.get(file.key).catch(() => null);
  if (!object) throw new HttpError(404, "Attachment not found");
  res.set({
    "Content-Type": file.mime || "application/octet-stream",
    "Content-Length": String(object.size),
    "Content-Disposition": `attachment; filename="${safeFilename(file.name)}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  object.body.on("error", next);
  res.on("close", () => object.body.destroy());
  object.body.pipe(res);
}

const parseMessage = (req: AuthRequest) => {
  const input = bodyInput.parse({
    body: req.body?.body,
    important: req.body?.important,
  });
  const files = (req.files as Express.Multer.File[] | undefined) || [];
  return { ...input, files };
};

async function contributorById(id: unknown) {
  const user: any = await User.findOne({
    _id: identifier(id),
    role: "contributor",
  })
    .select("name email active")
    .lean();
  if (!user) throw new HttpError(404, "Contributor not found");
  return user;
}

/* ---------- Admin ---------- */
export const messagesAdminRouter = Router();
/** Every conversation, newest activity first, with the count of unread replies. */
messagesAdminRouter.get("/messages", async (_req, res) => {
  const rows = await Message.aggregate([
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: "$contributor",
        last: { $first: "$$ROOT" },
        unread: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $eq: ["$fromAdmin", false] },
                  { $eq: ["$readAt", null] },
                ],
              },
              1,
              0,
            ],
          },
        },
        total: { $sum: 1 },
      },
    },
    { $sort: { "last.createdAt": -1 } },
  ]);
  const users = new Map(
    (
      await User.find({ _id: { $in: rows.map((r) => r._id) } })
        .select("name email active")
        .lean()
    ).map((u: any) => [String(u._id), u]),
  );
  ok(
    res,
    rows
      .filter((r) => users.has(String(r._id)))
      .map((r) => ({
        contributor: users.get(String(r._id)),
        unread: r.unread,
        total: r.total,
        last: {
          body: String(r.last.body).slice(0, 160),
          fromAdmin: r.last.fromAdmin,
          important: r.last.important,
          createdAt: r.last.createdAt,
        },
      })),
  );
});
messagesAdminRouter.get("/messages/unread", async (_req, res) => {
  ok(res, {
    unread: await Message.countDocuments({ fromAdmin: false, readAt: null }),
  });
});
messagesAdminRouter.get("/messages/attachments/:id", async (req, res, next) => {
  await sendAttachment(req.params.id, {}, res, next);
});
/** One conversation; opening it marks the contributor's replies as read. */
messagesAdminRouter.get("/messages/:contributorId", async (req, res) => {
  const contributor = await contributorById(req.params.contributorId);
  const messages = await Message.find({ contributor: contributor._id })
    .sort({ createdAt: 1 })
    .limit(500)
    .select(threadFields)
    .populate("sender", "name role")
    .lean();
  await Message.updateMany(
    { contributor: contributor._id, fromAdmin: false, readAt: null },
    { $set: { readAt: new Date() } },
  );
  ok(res, { contributor, messages });
});
messagesAdminRouter.post(
  "/messages/:contributorId",
  upload.array("files", MAX_FILES),
  async (req: AuthRequest, res) => {
    const contributor = await contributorById(req.params.contributorId);
    const { body, important, files } = parseMessage(req);
    const attachments = await storeAttachments(files);
    const message = await Message.create({
      contributor: contributor._id,
      sender: req.user._id,
      fromAdmin: true,
      body,
      important,
      attachments,
    });
    await audit(req, "message-sent", `contributor/${contributor._id}`, {
      message: String(message._id),
      important,
      attachments: attachments.length,
    });
    const emailed = await notifyMessage(contributor, {
      body,
      important,
      attachments: attachments.map((a) => a.name),
    });
    res.status(201);
    ok(res, { message, emailed });
  },
);

/* ---------- Contributor ---------- */
export const messagesRouter = Router();
const mine = (req: AuthRequest) => ({ contributor: req.user._id });
/** The contributor's conversation; opening it marks the admin's messages as read. */
messagesRouter.get("/messages", async (req: AuthRequest, res) => {
  const messages = await Message.find(mine(req))
    .sort({ createdAt: 1 })
    .limit(500)
    .select(threadFields)
    .populate("sender", "name role")
    .lean();
  await Message.updateMany(
    { ...mine(req), fromAdmin: true, readAt: null },
    { $set: { readAt: new Date() } },
  );
  ok(res, { messages });
});
/** Unread important messages from the admin, shown in a popup until read, and the unread total. */
messagesRouter.get("/messages/alerts", async (req: AuthRequest, res) => {
  const [alerts, unread] = await Promise.all([
    Message.find({
      ...mine(req),
      fromAdmin: true,
      important: true,
      readAt: null,
    })
      .sort({ createdAt: 1 })
      .select(threadFields)
      .populate("sender", "name role")
      .lean(),
    Message.countDocuments({ ...mine(req), fromAdmin: true, readAt: null }),
  ]);
  ok(res, { alerts, unread });
});
messagesRouter.get("/messages/unread", async (req: AuthRequest, res) => {
  ok(res, {
    unread: await Message.countDocuments({
      ...mine(req),
      fromAdmin: true,
      readAt: null,
    }),
  });
});
messagesRouter.get(
  "/messages/attachments/:id",
  async (req: AuthRequest, res, next) => {
    await sendAttachment(req.params.id, mine(req), res, next);
  },
);
/** Marks one admin message (or, without an id, all of them) as read. */
messagesRouter.post("/messages/read", async (req: AuthRequest, res) => {
  const { id } = z
    .object({
      id: z
        .string()
        .regex(/^[a-f0-9]{24}$/i)
        .optional(),
    })
    .strict()
    .parse(req.body ?? {});
  const result = await Message.updateMany(
    {
      ...mine(req),
      fromAdmin: true,
      readAt: null,
      ...(id ? { _id: id } : {}),
    },
    { $set: { readAt: new Date() } },
  );
  ok(res, { read: result.modifiedCount });
});
messagesRouter.post(
  "/messages",
  upload.array("files", MAX_FILES),
  async (req: AuthRequest, res) => {
    const { body, files } = parseMessage(req);
    const attachments = await storeAttachments(files);
    const message = await Message.create({
      contributor: req.user._id,
      sender: req.user._id,
      fromAdmin: false,
      body,
      attachments,
    });
    await audit(req, "message-reply", `contributor/${req.user._id}`, {
      message: String(message._id),
      attachments: attachments.length,
    });
    void notifyReply(req.user, {
      body,
      attachments: attachments.map((a) => a.name),
    });
    res.status(201);
    ok(res, { message });
  },
);
