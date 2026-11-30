import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Download,
  MessageSquare,
  Paperclip,
  Send,
} from "lucide-react";
import { api, errorMessage } from "../../lib/api";
import { toast } from "../../components/Feedback";
import { useUser } from "./Auth";
import { Empty, Skeleton } from "../../components/ui";

/*
 * Direct messages between the admin and a contributor. The admin picks a contributor
 * and writes (optionally marking the message important, which pops it up for the
 * contributor until read); the contributor sees one conversation and replies. Both can
 * attach files. The popup itself lives in components/ImportantMessages.tsx.
 */
export type Attachment = {
  _id: string;
  name: string;
  size?: number;
  mime?: string;
};
export type Message = {
  _id: string;
  sender?: { _id: string; name: string; role: string };
  fromAdmin: boolean;
  body: string;
  important: boolean;
  attachments: Attachment[];
  readAt?: string | null;
  createdAt: string;
};
type Conversation = {
  contributor: { _id: string; name: string; email: string; active: boolean };
  unread: number;
  total: number;
  last: {
    body: string;
    fromAdmin: boolean;
    important: boolean;
    createdAt: string;
  };
};
type Role = "admin" | "contributor";
export const MAX_FILES = 5;
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const size = (bytes?: number) =>
  !bytes
    ? ""
    : bytes > 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** Fetches a private attachment with the session and saves it under its own name. */
export async function downloadAttachment(role: Role, file: Attachment) {
  const response = await api.get(`/${role}/messages/attachments/${file._id}`, {
    responseType: "blob",
    timeout: 300_000,
  });
  const url = URL.createObjectURL(response.data as Blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
/** Sends a message (or reply) with its files; the API accepts multipart only. */
export async function sendMessage(
  path: string,
  body: string,
  files: File[],
  important = false,
) {
  const data = new FormData();
  data.append("body", body);
  if (important) data.append("important", "true");
  files.forEach((file) => data.append("files", file));
  return (await api.post(path, data, { timeout: 600_000 })).data.data;
}
/** Which API prefix serves this user's side of the conversation. */
export const messagesPath = (role: Role, contributorId?: string) =>
  role === "admin"
    ? `/admin/messages/${contributorId}`
    : "/contributor/messages";

export function AttachmentList({
  role,
  files,
}: {
  role: Role;
  files: Attachment[];
}) {
  if (!files?.length) return null;
  return (
    <div className="attachments">
      {files.map((file) => (
        <button
          key={file._id}
          type="button"
          title={`Download ${file.name}`}
          onClick={() =>
            downloadAttachment(role, file).catch((e) =>
              toast(errorMessage(e), "error"),
            )
          }
        >
          <Download size={14} aria-hidden />
          {file.name}
          {file.size ? (
            <span className="muted"> · {size(file.size)}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

export function Thread({
  role,
  messages,
}: {
  role: Role;
  messages: Message[];
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);
  if (!messages.length)
    return (
      <Empty
        title="No messages yet."
        message={
          role === "admin"
            ? "Write the first message below. Mark it important to show it as a popup to the contributor."
            : "Messages from the admin appear here. You can reply and attach files."
        }
      />
    );
  return (
    <div className="thread" role="log" aria-live="polite">
      {messages.map((m) => {
        const mine = role === "admin" ? m.fromAdmin : !m.fromAdmin;
        return (
          <article
            key={m._id}
            className={`bubble ${mine ? "mine" : ""} ${m.important ? "important" : ""}`}
          >
            <header>
              <strong>
                {m.fromAdmin ? "Admin" : m.sender?.name || "Contributor"}
              </strong>
              <span>{when(m.createdAt)}</span>
              {m.important && (
                <span className="important-tag">
                  <AlertTriangle size={12} aria-hidden /> IMPORTANT
                </span>
              )}
              {mine && m.readAt && <span>· Read</span>}
            </header>
            <div>{m.body}</div>
            <AttachmentList role={role} files={m.attachments} />
          </article>
        );
      })}
      <div ref={end} />
    </div>
  );
}

/** Message box: text, optional files and, for admins, the important switch. */
export function Composer({
  role,
  path,
  onSent,
  placeholder,
  compact = false,
}: {
  role: Role;
  path: string;
  onSent: (message: Message) => void;
  placeholder?: string;
  compact?: boolean;
}) {
  const [body, setBody] = useState(""),
    [files, setFiles] = useState<File[]>([]),
    [important, setImportant] = useState(false),
    [busy, setBusy] = useState(false),
    picker = useRef<HTMLInputElement>(null);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      const result = await sendMessage(path, body.trim(), files, important);
      setBody("");
      setFiles([]);
      setImportant(false);
      if (picker.current) picker.current.value = "";
      toast(
        result.emailed === false
          ? "Message saved. The email could not be sent, but it is in their workspace."
          : role === "admin"
            ? "Message sent."
            : "Reply sent to the admin.",
        "success",
      );
      onSent(result.message);
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={`composer ${compact ? "compact" : ""}`} onSubmit={submit}>
      <label
        className="sr-only"
        htmlFor={`composer-${compact ? "popup" : "page"}`}
      >
        Message
      </label>
      <textarea
        id={`composer-${compact ? "popup" : "page"}`}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={5000}
        required
        placeholder={
          placeholder ||
          (role === "admin"
            ? "Write to this contributor…"
            : "Write your reply to the admin…")
        }
      />
      {files.length > 0 && (
        <div className="file-list" aria-label="Files to send">
          {files.map((file, i) => (
            <span key={`${file.name}-${i}`} className="pill">
              <Paperclip size={12} aria-hidden /> {file.name} ({size(file.size)}
              )
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                onClick={() => setFiles(files.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="composer-row">
        <div className="composer-row">
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.zip,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.md"
            onChange={(e) =>
              setFiles(
                [...files, ...Array.from(e.target.files || [])].slice(
                  0,
                  MAX_FILES,
                ),
              )
            }
          />
          <button
            type="button"
            className="button secondary"
            onClick={() => picker.current?.click()}
            disabled={busy || files.length >= MAX_FILES}
          >
            <Paperclip size={16} aria-hidden /> Attach files
          </button>
          {role === "admin" && (
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={important}
                onChange={(e) => setImportant(e.target.checked)}
              />{" "}
              Mark as important (shows as a popup until read)
            </label>
          )}
        </div>
        <button className="button" disabled={busy || !body.trim()}>
          <Send size={16} aria-hidden /> {busy ? "Sending…" : "Send"}
        </button>
      </div>
      <small className="muted">
        Up to {MAX_FILES} files: PDF, images, Office documents, text or ZIP.
      </small>
    </form>
  );
}

export default function Messages() {
  const user = useUser(),
    client = useQueryClient(),
    navigate = useNavigate(),
    { contributorId } = useParams();
  const role = user.role as Role;
  const contributor = role === "admin" ? contributorId : "me";
  const conversations = useQuery({
    queryKey: ["conversations"],
    queryFn: async () =>
      (await api.get("/admin/messages")).data.data as Conversation[],
    enabled: role === "admin",
    refetchInterval: 60_000,
  });
  const contributors = useQuery({
    queryKey: ["contributors"],
    queryFn: async () =>
      (await api.get("/admin/contributors")).data.data as {
        _id: string;
        name: string;
        email: string;
      }[],
    enabled: role === "admin",
  });
  const thread = useQuery({
    queryKey: ["messages", role, contributor],
    queryFn: async () =>
      (await api.get(messagesPath(role, contributorId))).data.data as {
        contributor?: Conversation["contributor"];
        messages: Message[];
      },
    enabled: Boolean(contributor),
    refetchInterval: 30_000,
  });
  // Opening a thread marks it read on the server: refresh the badges and the popup.
  useEffect(() => {
    if (thread.data) {
      client.invalidateQueries({ queryKey: ["messages-unread"] });
      client.invalidateQueries({ queryKey: ["message-alerts"] });
      if (role === "admin")
        client.invalidateQueries({ queryKey: ["conversations"] });
    }
  }, [thread.data, client, role]);
  const refresh = () => {
    thread.refetch();
    if (role === "admin") conversations.refetch();
  };
  const current = thread.data?.contributor;
  return (
    <>
      <h2>
        {role === "admin"
          ? "Messages to contributors."
          : "Your messages with the admin."}
      </h2>
      <div className={role === "admin" ? "messages-layout" : ""}>
        {role === "admin" && (
          <aside className="card conversation-pane">
            <label>
              New message to
              <select
                value=""
                onChange={(e) =>
                  e.target.value &&
                  navigate(`/admin/messages/${e.target.value}`)
                }
              >
                <option value="">Choose a contributor…</option>
                {contributors.data?.map((c) => (
                  <option key={c._id} value={c._id}>
                    {c.name} · {c.email}
                  </option>
                ))}
              </select>
            </label>
            <div className="conversation-list">
              {conversations.isPending && <Skeleton count={3} />}
              {conversations.data?.map((c) => (
                <button
                  key={c.contributor._id}
                  type="button"
                  className={
                    c.contributor._id === contributorId ? "active" : ""
                  }
                  onClick={() =>
                    navigate(`/admin/messages/${c.contributor._id}`)
                  }
                >
                  <span className="conversation-head">
                    <strong>{c.contributor.name}</strong>
                    {c.unread > 0 && (
                      <span className="unread-badge">{c.unread}</span>
                    )}
                  </span>
                  <small>
                    {c.last.fromAdmin ? "You: " : ""}
                    {c.last.important ? "⚠ " : ""}
                    {c.last.body}
                  </small>
                  <small>{when(c.last.createdAt)}</small>
                </button>
              ))}
              {conversations.data && !conversations.data.length && (
                <p className="muted">
                  No conversations yet. Pick a contributor above to start one.
                </p>
              )}
            </div>
          </aside>
        )}
        <section className="card">
          {role === "admin" && !contributorId ? (
            <Empty
              title="Pick a contributor."
              message="Choose someone from the list to read your conversation or start a new one."
            />
          ) : thread.isPending ? (
            <Skeleton count={3} />
          ) : thread.isError ? (
            <p className="notice error">{errorMessage(thread.error)}</p>
          ) : (
            <>
              {current && (
                <p className="muted conversation-with">
                  <MessageSquare size={14} aria-hidden /> Conversation with{" "}
                  <strong>{current.name}</strong> ({current.email})
                  {!current.active && " · account deactivated"}
                </p>
              )}
              <Thread role={role} messages={thread.data?.messages || []} />
              <Composer
                role={role}
                path={messagesPath(role, contributorId)}
                onSent={refresh}
              />
            </>
          )}
        </section>
      </div>
    </>
  );
}
