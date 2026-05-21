"use client";

import { EmptyState, SectionHeader } from "@devhub/ui/components/dh-atoms";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

type Kind = "appInstance" | "workspace";

export function LogsViewer({ kind, name }: { kind: Kind; name: string }) {
  const procedure = kind === "appInstance" ? trpc.appInstance.pods : trpc.workspace.pods;
  const pods = useQuery({
    ...procedure.queryOptions({ name }),
    refetchInterval: 10000,
  });
  const podList = pods.data ?? [];

  // Derived state: the user can override the default selection, but if they
  // haven't (or their override is no longer in the list), fall back to the
  // running pod / first pod. Computing this at render avoids the two-effect
  // round-trip the previous version did with setSelectedPod + setSelected
  // Container, which produced a transient "empty selection" flash on every
  // pod-list change.
  const [userPod, setUserPod] = useState<string | null>(null);
  const [userContainer, setUserContainer] = useState<string | null>(null);

  const selectedPod =
    (userPod && podList.some((p) => p.name === userPod) ? userPod : null) ??
    (podList.find((p) => p.phase === "Running") ?? podList[0])?.name ??
    "";
  const currentPod = podList.find((p) => p.name === selectedPod);
  const selectedContainer =
    (userContainer && currentPod?.containers.includes(userContainer) ? userContainer : null) ??
    currentPod?.containers[0] ??
    "";

  if (pods.isLoading) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="terminal" title="Loading pods…" />
      </DhCard>
    );
  }
  if (podList.length === 0) {
    return (
      <DhCard padding={32}>
        <EmptyState
          icon="terminal"
          title="No pods yet"
          body="Logs become available once the workload's pod is scheduled."
        />
      </DhCard>
    );
  }

  return (
    <DhCard padding={0}>
      <div
        style={{
          padding: "12px 16px",
          borderBottom: "1px solid var(--border)",
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <SectionHeader title="Pod logs" eyebrow="streaming" dense style={{ margin: 0 }} />
        <div style={{ flex: 1 }} />
        <Select
          value={selectedPod}
          onChange={setUserPod}
          options={podList.map((p) => ({ value: p.name, label: `${p.name} · ${p.phase}` }))}
          minWidth={220}
        />
        {currentPod && currentPod.containers.length > 1 && (
          <Select
            value={selectedContainer}
            onChange={setUserContainer}
            options={currentPod.containers.map((c) => ({ value: c, label: c }))}
            minWidth={140}
          />
        )}
      </div>
      {selectedPod && (
        <StreamPane key={`${selectedPod}/${selectedContainer}`} pod={selectedPod} container={selectedContainer} />
      )}
    </DhCard>
  );
}

function StreamPane({ pod, container }: { pod: string; container: string }) {
  const [lines, setLines] = useState<string[]>([]);
  const [follow, setFollow] = useState(true);
  const [status, setStatus] = useState<"connecting" | "streaming" | "closed" | "error">("connecting");
  // Bumping this re-runs the stream effect — EventSource has no auto-retry once
  // we close it on error, so the Reconnect button drives recovery manually.
  const [reconnectKey, setReconnectKey] = useState(0);
  const scrollerRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(follow);
  followRef.current = follow;

  useEffect(() => {
    setLines([]);
    setStatus("connecting");

    // Always request a live tail; the Pause button below toggles client-side
    // auto-scroll only — tearing down the stream on every pause/resume would
    // drop the in-flight buffer and reset the line cap.
    const params = new URLSearchParams({ follow: "1", tail: "300" });
    if (container) params.set("container", container);

    // Namespace is resolved server-side from the user's active org, so the
    // client only needs to identify the pod.
    const url = `/api/logs/${encodeURIComponent(pod)}?${params.toString()}`;

    const es = new EventSource(url, { withCredentials: true });
    es.addEventListener("open", () => setStatus("streaming"));
    es.addEventListener("log", (ev: MessageEvent) => {
      setLines((prev) => {
        const next = [...prev, ev.data as string];
        return next.length > 2000 ? next.slice(next.length - 2000) : next;
      });
    });
    es.addEventListener("error", () => {
      setStatus("error");
      es.close();
    });

    return () => {
      es.close();
      setStatus("closed");
    };
  }, [pod, container, reconnectKey]);

  // Auto-scroll when following.
  useEffect(() => {
    if (!followRef.current) return;
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: 480 }}>
      <pre
        ref={scrollerRef}
        style={{
          flex: 1,
          margin: 0,
          padding: "12px 16px",
          fontFamily: "var(--font-mono)",
          fontSize: 11.5,
          lineHeight: 1.5,
          color: "var(--fg)",
          background: "var(--code-bg)",
          overflow: "auto",
          whiteSpace: "pre",
        }}
      >
        {lines.length === 0 ? "(waiting for log output…)" : lines.join("\n")}
      </pre>
      <div
        style={{
          padding: "8px 16px",
          borderTop: "1px solid var(--border)",
          display: "flex",
          alignItems: "center",
          gap: 10,
          background: "var(--bg-sunken)",
          fontSize: 11.5,
          color: "var(--fg-muted)",
        }}
      >
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            color: status === "streaming" ? "var(--status-ready)" : status === "error" ? "var(--status-failed)" : "var(--fg-subtle)",
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              background: "currentColor",
              animation: status === "streaming" ? "dh-pulse-soft 1.6s ease-in-out infinite" : undefined,
            }}
          />
          {status}
        </span>
        <span>{lines.length} lines</span>
        <span style={{ flex: 1 }} />
        {status === "error" && (
          <DhButton
            size="sm"
            variant="ghost"
            icon="restart"
            onClick={() => setReconnectKey((k) => k + 1)}
          >
            Reconnect
          </DhButton>
        )}
        <DhButton size="sm" variant="ghost" icon={follow ? "pause" : "play"} onClick={() => setFollow((f) => !f)}>
          {follow ? "Pause" : "Follow"}
        </DhButton>
        <DhIconButton
          name="copy"
          title="Copy"
          size="sm"
          onClick={() => copyToClipboard(lines.join("\n"))}
        />
      </div>
    </div>
  );
}

/**
 * Writes `text` to the clipboard. `navigator.clipboard` is undefined on
 * non-secure origins (plain HTTP); without this branch the copy would
 * silently no-op, so surface an explicit toast instead of doing nothing.
 */
async function copyToClipboard(text: string) {
  if (!navigator.clipboard) {
    toast.error("Copy requires HTTPS");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    toast.error("Failed to copy to clipboard");
  }
}

function Select<T extends string>({
  value,
  onChange,
  options,
  minWidth,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  minWidth?: number;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      style={{
        height: 30,
        padding: "0 8px",
        fontSize: 12,
        background: "var(--bg-elev)",
        border: "1px solid var(--border)",
        borderRadius: "var(--r-2)",
        color: "var(--fg)",
        fontFamily: "var(--font-mono)",
        minWidth,
        cursor: "pointer",
      }}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

