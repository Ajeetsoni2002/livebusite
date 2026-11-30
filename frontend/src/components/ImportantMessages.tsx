import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { useWorkspaceRole } from "../lib/session";
import { toast } from "./Feedback";
import {
  AttachmentList,
  Composer,
  type Message,
} from "../features/staff/Messages";

/*
 * The popup a signed-in contributor sees, on any page, while an important message from
 * the admin is unread: the whole message, its files, and a reply box. "Later" hides it
 * for this browser session only; it comes back at the next sign-in or visit until the
 * contributor marks it read.
 */
const SNOOZE_KEY = "buit-important-snoozed";
const snoozed = (): Set<string> => {
  try {
    return new Set<string>(
      JSON.parse(sessionStorage.getItem(SNOOZE_KEY) || "[]"),
    );
  } catch {
    return new Set<string>();
  }
};
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });

export default function ImportantMessages() {
  const role = useWorkspaceRole(),
    client = useQueryClient(),
    { pathname } = useLocation(),
    dialog = useRef<HTMLDialogElement>(null),
    [hidden, setHidden] = useState<Set<string>>(snoozed);
  const query = useQuery({
    queryKey: ["message-alerts"],
    queryFn: async () =>
      (await api.get("/contributor/messages/alerts")).data.data as {
        alerts: Message[];
        unread: number;
      },
    enabled: role === "contributor",
    staleTime: 20_000,
    refetchInterval: 120_000,
    retry: false,
  });
  const refetch = query.refetch;
  // Every page change (the home page included) looks again, so a new message shows up.
  useEffect(() => {
    if (role === "contributor") void refetch();
  }, [pathname, role, refetch]);
  // The messages page shows the whole conversation itself and marks it read.
  const onMessagesPage = pathname.startsWith("/contributor/messages");
  const alerts = (query.data?.alerts || []).filter((m) => !hidden.has(m._id));
  const current = onMessagesPage ? undefined : alerts[0];
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (current && !element.open) element.showModal();
    if (!current && element.open) element.close();
  }, [current]);
  async function markRead(id: string) {
    try {
      await api.post("/contributor/messages/read", { id });
      await refetch();
      client.invalidateQueries({ queryKey: ["messages-unread"] });
      client.invalidateQueries({ queryKey: ["messages"] });
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  }
  function later(id: string) {
    const next = new Set(hidden).add(id);
    setHidden(next);
    try {
      sessionStorage.setItem(SNOOZE_KEY, JSON.stringify([...next]));
    } catch {
      /* Session storage is a convenience only. */
    }
  }
  if (role !== "contributor") return null;
  return (
    <dialog
      ref={dialog}
      className="important-dialog"
      aria-labelledby="important-title"
      onCancel={(e) => {
        e.preventDefault();
        if (current) later(current._id);
      }}
    >
      {current && (
        <>
          <div className="important-head">
            <AlertTriangle size={28} aria-hidden />
            <div>
              <h2 id="important-title">Important message</h2>
              <small>
                From the admin · {when(current.createdAt)}
                {alerts.length > 1 && ` · 1 of ${alerts.length} unread`}
              </small>
            </div>
          </div>
          <div className="important-body">
            <p className="important-text">{current.body}</p>
            <AttachmentList role="contributor" files={current.attachments} />
            <h3>Reply</h3>
            <Composer
              role="contributor"
              path="/contributor/messages"
              compact
              placeholder="Write your reply here. You can attach files for the admin."
              onSent={() => markRead(current._id)}
            />
            <div className="row-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => later(current._id)}
              >
                Later
              </button>
              <Link
                className="button secondary"
                to="/contributor/messages"
                onClick={() => later(current._id)}
              >
                Open all messages
              </Link>
              <button
                type="button"
                className="button"
                onClick={() => markRead(current._id)}
              >
                <Check size={16} aria-hidden /> I have read this
              </button>
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
