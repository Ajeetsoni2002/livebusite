import mongoose, { Schema } from "mongoose";
const ref = (model: string, required = false) => ({
  type: Schema.Types.ObjectId,
  ref: model,
  required,
});
const model = (name: string, schema: Schema): mongoose.Model<any> =>
  mongoose.models[name] || mongoose.model(name, schema);
const options = { timestamps: true, strict: true };
const taxonomy = {
  name: { type: String, required: true, maxlength: 160 },
  slug: { type: String, required: true, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ },
  order: { type: Number, default: 0 },
  active: { type: Boolean, default: true },
  aliases: [String],
};
export const University = model(
  "University",
  new Schema({ ...taxonomy, notice: String }, options),
);
export const Program = model(
  "Program",
  new Schema({ ...taxonomy, university: ref("University", true) }, options),
);
export const Branch = model(
  "Branch",
  new Schema(
    { ...taxonomy, program: ref("Program", true), code: String },
    options,
  ),
);
export const Semester = model(
  "Semester",
  new Schema(
    {
      ...taxonomy,
      program: ref("Program", true),
      number: { type: Number, required: true, min: 1, max: 20 },
    },
    options,
  ),
);
export const Subject = model(
  "Subject",
  new Schema(
    {
      ...taxonomy,
      code: { type: String, required: true },
      scheme: String,
      verified: { type: Boolean, default: false },
      originalLabel: String,
    },
    options,
  ),
);
const offeringSchema = new Schema(
  {
    subject: ref("Subject", true),
    branch: ref("Branch", true),
    semester: ref("Semester", true),
    program: ref("Program", true),
    scheme: { type: String, default: "" },
  },
  options,
);
offeringSchema.index(
  { subject: 1, branch: 1, semester: 1, scheme: 1 },
  { unique: true },
);
export const SubjectOffering = model("SubjectOffering", offeringSchema);
const assetSchema = new Schema(
  {
    key: { type: String, required: true },
    hash: { type: String, required: true },
    size: Number,
    mime: String,
    originalName: String,
    sources: [String],
    thumbnailKey: String,
    thumbnailVersion: Number,
    deletedAt: Date,
  },
  options,
);
assetSchema.index({ hash: 1 }, { unique: true });
export const FileAsset = model("FileAsset", assetSchema);
// Versioned files: the original upload is never overwritten. `asset` is always the
// file the public receives (the watermarked active version once processing is done).
const fileVersions = new Schema(
  {
    original: ref("FileAsset"),
    processed: ref("FileAsset"),
    processedMeta: Schema.Types.Mixed,
    watermarked: {
      original: ref("FileAsset"),
      processed: ref("FileAsset"),
      originalSignature: String,
      processedSignature: String,
    },
  },
  { _id: false },
);
const watermarkState = new Schema(
  {
    status: {
      type: String,
      enum: ["none", "queued", "running", "done", "skipped", "failed"],
      default: "none",
    },
    // New uploads stay off public routes until their first watermark is ready.
    hold: { type: Boolean, default: false },
    text: String,
    revision: Number,
    reason: String,
    error: String,
    appliedAt: Date,
    // Version of the processing pipeline (see WATERMARK_FORMAT); older items are re-run automatically.
    format: Number,
  },
  { _id: false },
);
const contentFields = {
  title: { type: String, required: true, maxlength: 240 },
  slug: { type: String, required: true },
  offerings: [ref("SubjectOffering")],
  asset: ref("FileAsset"),
  author: ref("User"),
  credit: String,
  tags: [String],
  status: {
    type: String,
    enum: ["draft", "pending", "published", "rejected"],
    default: "draft",
  },
  rejectionReason: String,
  // The last correction an admin emailed to the contributor; cleared when they edit.
  correction: {
    type: new Schema(
      { message: String, sentAt: Date, by: ref("User") },
      { _id: false },
    ),
    default: undefined,
  },
  featured: { type: Boolean, default: false },
  deletedAt: { type: Date, default: null },
  publishedAt: Date,
  downloads: { type: Number, default: 0 },
  views: { type: Number, default: 0 },
  revisions: [
    { asset: ref("FileAsset"), replacedAt: Date, actor: ref("User") },
  ],
  provenance: Schema.Types.Mixed,
  metadataNeedsReview: { type: Boolean, default: false },
  files: { type: fileVersions, default: undefined },
  activeVersion: {
    type: String,
    enum: ["original", "processed"],
    default: "original",
  },
  watermark: { type: watermarkState, default: undefined },
  // Content fingerprint for duplicate detection (see lib/fingerprint.ts). `by` says whether
  // the uploader's browser sent it or the fingerprint job computed it from the stored file.
  fingerprint: {
    type: new Schema(
      {
        v: { type: Number, required: true },
        pages: [String],
        text: {
          type: new Schema(
            { chars: Number, shingles: Number, sketch: [Number] },
            { _id: false },
          ),
          default: null,
        },
        // Word-group sketch of the text layer or, for a scan, of its OCR text.
        ocr: {
          type: new Schema(
            { chars: Number, shingles: Number, sketch: [Number] },
            { _id: false },
          ),
          default: null,
        },
        source: ref("FileAsset"),
        by: { type: String, enum: ["browser", "server"] },
        computedAt: Date,
      },
      { _id: false },
    ),
    default: undefined,
  },
  // Set by the fingerprint job when the content matches an older item (see
  // processing/fingerprint.ts); `duplicateOverride` records an admin's decision to keep it.
  duplicateOf: {
    type: new Schema(
      {
        item: Schema.Types.ObjectId,
        title: String,
        similarity: Number,
        basis: String,
        detectedAt: Date,
      },
      { _id: false },
    ),
    default: undefined,
  },
  duplicateOverride: Boolean,
};
const paperSchema = new Schema(
  {
    ...contentFields,
    year: { type: Number, min: 1900, max: 2200 },
    session: String,
    examType: {
      type: String,
      enum: ["Mid-Sem", "End-Sem", "Supplementary", "Other", "Unknown"],
      default: "Unknown",
    },
    scheme: String,
  },
  options,
);
const noteSchema = new Schema(
  {
    ...contentFields,
    format: { type: String, enum: ["pdf", "markdown"], default: "pdf" },
    markdown: { type: String, maxlength: 100_000 },
    unit: String,
    topic: String,
  },
  options,
);
for (const schema of [paperSchema, noteSchema]) {
  schema.index({ slug: 1 }, { unique: true });
  schema.index({ status: 1, deletedAt: 1, offerings: 1, createdAt: -1 });
  schema.index({ status: 1, deletedAt: 1, downloads: -1 });
  schema.index({ title: "text", tags: "text", credit: "text" });
}
export const Paper = model("Paper", paperSchema);
export const Note = model("Note", noteSchema);
const userSchema = new Schema(
  {
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      unique: true,
    },
    name: { type: String, required: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ["admin", "contributor"], required: true },
    active: { type: Boolean, default: true },
    trusted: { type: Boolean, default: false },
    mustChangePassword: { type: Boolean, default: true },
    failedLogins: { type: Number, default: 0 },
    lockedUntil: Date,
    // Students who created their own contributor account from the site.
    selfRegistered: { type: Boolean, default: false },
    // Set when the owner opened a link sent to this address (sign-up or password reset).
    emailVerifiedAt: Date,
    phone: String,
    branch: String,
    semester: Number,
    firstLoginAt: Date,
    // How a contributor appears publicly (leaderboard, paper credits).
    profile: {
      visibility: {
        type: String,
        enum: ["public", "anonymous"],
        default: "public",
      },
      displayName: { type: String, maxlength: 60 },
      bio: { type: String, maxlength: 160 },
      photoKey: String,
      // UPI QR image the admin scans to pay this contributor; required before uploading.
      paymentQrKey: String,
    },
  },
  options,
);
export const User = model("User", userSchema);
const sessionSchema = new Schema(
  {
    user: ref("User", true),
    refreshHash: { type: String, required: true },
    revokedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  options,
);
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const Session = model("Session", sessionSchema);
// Single-use "forgot password" links; only the hash of the token is stored.
const passwordResetSchema = new Schema(
  {
    user: ref("User", true),
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  options,
);
passwordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const PasswordReset = model("PasswordReset", passwordResetSchema);
/*
 * A sign-up waiting for its email link. The account is created only when the link is
 * opened, so nobody can register someone else's address. `user` is set instead of
 * `signup` when an older account that was never verified signs in.
 */
const emailVerificationSchema = new Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    signup: {
      name: String,
      passwordHash: String,
      phone: String,
      branch: String,
      semester: Number,
    },
    user: ref("User"),
  },
  options,
);
emailVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
emailVerificationSchema.index({ email: 1 });
export const EmailVerification = model(
  "EmailVerification",
  emailVerificationSchema,
);
export const AuditLog = model(
  "AuditLog",
  new Schema(
    {
      actor: ref("User"),
      action: { type: String, required: true },
      target: String,
      ipHash: String,
      details: Schema.Types.Mixed,
    },
    options,
  ),
);
const inboxFields = {
  message: { type: String, required: true, maxlength: 2000 },
  email: String,
  status: {
    type: String,
    enum: ["open", "in-progress", "resolved"],
    default: "open",
  },
  response: String,
  contentType: String,
  content: Schema.Types.ObjectId,
  offering: ref("SubjectOffering"),
  year: Number,
};
export const Report = model("Report", new Schema(inboxFields, options));
export const PaperRequest = model(
  "PaperRequest",
  new Schema(inboxFields, options),
);
// Direct messages between the admin and a contributor (see modules/messages.ts): one
// conversation per contributor, `readAt` set when the other side has seen the message.
const messageSchema = new Schema(
  {
    contributor: ref("User", true),
    sender: ref("User", true),
    fromAdmin: { type: Boolean, required: true },
    body: { type: String, required: true, maxlength: 5000 },
    // Shown to the contributor in a popup until read.
    important: { type: Boolean, default: false },
    attachments: [
      new Schema({
        key: { type: String, required: true },
        name: { type: String, required: true },
        size: Number,
        mime: String,
      }),
    ],
    readAt: { type: Date, default: null },
  },
  options,
);
messageSchema.index({ contributor: 1, createdAt: 1 });
messageSchema.index({ contributor: 1, fromAdmin: 1, readAt: 1 });
export const Message = model("Message", messageSchema);
const visitorSchema = new Schema({
  day: String,
  visitor: String,
  expiresAt: Date,
});
visitorSchema.index({ day: 1, visitor: 1 }, { unique: true });
visitorSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const DailyVisitor = model("DailyVisitor", visitorSchema);
const eventSchema = new Schema({
  eventId: { type: String, unique: true },
  day: String,
  visitor: String,
  kind: String,
  content: String,
  query: String,
  expiresAt: Date,
});
eventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const AnalyticsEvent = model("AnalyticsEvent", eventSchema);
export const DailyStats = model(
  "DailyStats",
  new Schema({
    day: { type: String, unique: true },
    visitors: { type: Number, default: 0 },
    pageViews: { type: Number, default: 0 },
    downloads: { type: Number, default: 0 },
    contentViews: { type: Number, default: 0 },
    searches: { type: Number, default: 0 },
    devices: { type: Map, of: Number },
    browsers: { type: Map, of: Number },
    os: { type: Map, of: Number },
    referrers: { type: Map, of: Number },
    countries: { type: Map, of: Number },
    cities: { type: Map, of: Number },
  }),
);
// One row per download action so staff can see who took what. Visitors stay
// anonymous (daily rotating hash); signed-in staff are named and flagged.
const downloadLogSchema = new Schema({
  eventId: { type: String, unique: true },
  at: { type: Date, default: Date.now },
  day: String,
  hour: Number,
  kind: String,
  content: Schema.Types.ObjectId,
  title: String,
  slug: String,
  subjects: [String],
  branches: [String],
  semesters: [String],
  year: Number,
  examType: String,
  visitor: String,
  staff: { type: Boolean, default: false },
  userName: String,
  userRole: String,
  device: String,
  browser: String,
  os: String,
  country: String,
  region: String,
  city: String,
  page: String,
  expiresAt: Date,
});
downloadLogSchema.index({ at: -1 });
downloadLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const DownloadLog = model("DownloadLog", downloadLogSchema);
const metricSchema = new Schema({
  day: String,
  kind: String,
  key: String,
  count: { type: Number, default: 0 },
  zeroResults: { type: Number, default: 0 },
});
metricSchema.index({ day: 1, kind: 1, key: 1 }, { unique: true });
export const DailyMetric = model("DailyMetric", metricSchema);
// A payment made to a contributor; earnings minus the sum of these is what is due.
const payoutSchema = new Schema(
  {
    contributor: ref("User", true),
    amount: { type: Number, required: true, min: 1 },
    note: { type: String, maxlength: 200 },
    paidBy: ref("User"),
  },
  options,
);
payoutSchema.index({ contributor: 1, createdAt: -1 });
export const Payout = model("Payout", payoutSchema);
// Jobs and internships posted by admins; students apply with a short form.
const jobPostSchema = new Schema(
  {
    title: { type: String, required: true, maxlength: 160 },
    slug: { type: String, required: true, unique: true },
    kind: { type: String, enum: ["job", "internship"], required: true },
    company: { type: String, required: true, maxlength: 120 },
    location: { type: String, maxlength: 120 },
    mode: {
      type: String,
      enum: ["onsite", "remote", "hybrid"],
      default: "onsite",
    },
    pay: { type: String, maxlength: 80 },
    duration: { type: String, maxlength: 80 },
    eligibility: { type: String, maxlength: 400 },
    description: { type: String, required: true, maxlength: 8000 },
    deadline: Date,
    // Optional: send applicants to the company's own form instead of ours.
    externalUrl: String,
    active: { type: Boolean, default: true },
    applications: { type: Number, default: 0 },
    author: ref("User"),
  },
  options,
);
jobPostSchema.index({ active: 1, createdAt: -1 });
export const JobPost = model("JobPost", jobPostSchema);
const jobApplicationSchema = new Schema(
  {
    post: ref("JobPost", true),
    name: { type: String, required: true, maxlength: 120 },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, required: true },
    branch: String,
    semester: Number,
    graduationYear: Number,
    college: { type: String, maxlength: 160 },
    resumeUrl: { type: String, required: true },
    note: { type: String, maxlength: 1500 },
    status: {
      type: String,
      enum: ["new", "shortlisted", "rejected", "hired"],
      default: "new",
    },
  },
  options,
);
jobApplicationSchema.index({ post: 1, email: 1 }, { unique: true });
jobApplicationSchema.index({ post: 1, createdAt: -1 });
export const JobApplication = model("JobApplication", jobApplicationSchema);
export const publicationFilter = { status: "published", deletedAt: null };
export const taxonomyModels = {
  universities: University,
  programs: Program,
  branches: Branch,
  semesters: Semester,
  subjects: Subject,
  offerings: SubjectOffering,
};
export const contentModels = { papers: Paper, notes: Note };

export const Setting = model(
  "Setting",
  new Schema(
    {
      key: { type: String, required: true, unique: true },
      value: Schema.Types.Mixed,
      revision: { type: Number, default: 1 },
      updatedBy: ref("User"),
    },
    options,
  ),
);
const jobSchema = new Schema(
  {
    type: {
      type: String,
      enum: ["watermark", "thumbnail", "fingerprint"],
      required: true,
    },
    contentType: { type: String, enum: ["papers", "notes"], required: true },
    content: { type: Schema.Types.ObjectId, required: true },
    status: {
      type: String,
      enum: ["queued", "running", "done", "failed"],
      default: "queued",
    },
    attempts: { type: Number, default: 0 },
    runAfter: { type: Date, default: () => new Date() },
    leaseUntil: Date,
    error: String,
    batch: String,
    requestedBy: ref("User"),
    startedAt: Date,
    finishedAt: Date,
    durationMs: Number,
  },
  options,
);
jobSchema.index({ status: 1, runAfter: 1, createdAt: 1 });
jobSchema.index({ content: 1, type: 1, status: 1 });
jobSchema.index(
  { finishedAt: 1 },
  {
    expireAfterSeconds: 30 * 86_400,
    partialFilterExpression: { status: "done" },
  },
);
export const ProcessingJob = model("ProcessingJob", jobSchema);

// Students asking for a contributor account; an admin approves (creating the account) or rejects.
const contributorRequestSchema = new Schema(
  {
    name: { type: String, required: true, maxlength: 120 },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: String,
    branch: String,
    semester: Number,
    institution: String,
    message: { type: String, required: true, maxlength: 1500 },
    existingAccount: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ["open", "approved", "rejected"],
      default: "open",
    },
    note: String,
    handledBy: ref("User"),
    handledAt: Date,
    user: ref("User"),
  },
  options,
);
contributorRequestSchema.index({ status: 1, createdAt: -1 });
contributorRequestSchema.index({ email: 1, status: 1 });
export const ContributorRequest = model(
  "ContributorRequest",
  contributorRequestSchema,
);

// A subject's syllabus (units, objectives, books) as Markdown, shown on its own public page.
const syllabusSchema = new Schema(
  {
    subject: { ...ref("Subject", true), unique: true },
    slug: {
      type: String,
      required: true,
      unique: true,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    },
    subtitle: { type: String, maxlength: 160 },
    credits: { L: Number, T: Number, P: Number, total: Number },
    markdown: { type: String, required: true, maxlength: 60_000 },
    published: { type: Boolean, default: true },
    updatedBy: ref("User"),
  },
  options,
);
export const Syllabus = model("Syllabus", syllabusSchema);
