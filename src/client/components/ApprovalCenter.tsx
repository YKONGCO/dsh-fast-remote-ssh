import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Ban, Check, ShieldCheck, X } from "lucide-react";
import { api, desktop } from "../api";
import type { ApprovalRequest } from "../types";
import { Button } from "./ui/button";
import { sshPortalContainer } from "../portal";

const ruleSourceLabels: Record<string, string> = {
  builtin: "内置规则",
  user: "自定义规则",
  legacy_whitelist: "旧版白名单",
  analysis: "静态分析",
};
const aiDecisionLabels: Record<string, string> = {
  approve: "建议批准",
  reject: "建议拒绝",
};

/**
 * Approval requests shown as a non-blocking dock in the corner of the page.
 *
 * The desktop app used a centered modal; inside the harness page that modal
 * covered the whole editor for a single command prompt and felt out of place.
 * A docked card keeps the request visible with one-click approve/reject while
 * leaving the page usable, and collapses to the sidebar badge when dismissed.
 */
export function ApprovalCenter({
  enabled = true,
  mode = "nav",
  onResolved,
  onOpenSettings,
}: {
  enabled?: boolean;
  mode?: "nav" | "overlay";
  onResolved?: () => void;
  onOpenSettings?: () => void;
}) {
  const [requests, setRequests] = useState<ApprovalRequest[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const known = useRef(new Set<string>());
  const dismissed = useRef(new Set<string>());
  const available = enabled && desktop;
  useEffect(() => {
    if (!available) return;
    let disposed = false;
    let loading = false;
    const load = async () => {
      setNow(Date.now());
      if (loading) return;
      loading = true;
      try {
        const next = await api<ApprovalRequest[]>("pending_approvals");
        if (disposed) return;
        if (!Array.isArray(next)) return;
        const fresh = next.filter(
          (request) =>
            !known.current.has(request.id) && !dismissed.current.has(request.id),
        );
        if (fresh.length > 0) {
          setOpen(true);
          setError("");
        }
        if (known.current.size > 0 && next.length === 0) setOpen(false);
        known.current = new Set(next.map((request) => request.id));
        setRequests(next);
      } catch {
        if (!disposed) setError("无法刷新审批请求，请检查后台服务。");
      } finally {
        loading = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), 1000);
    window.addEventListener("focus", load);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [available]);
  if (!enabled) return null;
  const request = requests[0];
  const remainingSeconds = request
    ? Math.max(0, Math.ceil((Date.parse(request.expires_at) - now) / 1000))
    : 0;
  const dismiss = () => {
    if (busy) return;
    if (request) dismissed.current.add(request.id);
    setOpen(false);
  };
  async function decide(approved: boolean) {
    if (!request || busy) return;
    setBusy(true);
    setError("");
    try {
      await api("resolve_approval", { id: request.id, approved });
      setRequests((current) =>
        current.filter((item) => item.id !== request.id),
      );
      if (requests.length === 1) setOpen(false);
      onResolved?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const dock =
    open && typeof document !== "undefined"
      ? createPortal(
          <section
            className="approval-dock"
            role="dialog"
            aria-label="命令审批"
            aria-modal="false"
          >
            <header className="approval-dock-head">
              <span className="approval-dock-icon">
                <ShieldCheck size={16} />
              </span>
              <div className="approval-dock-title">
                <strong>命令审批</strong>
                <span>
                  {request
                    ? requests.length > 1
                      ? `${requests.length} 条待处理，当前第 1 条`
                      : "等待你的决定"
                    : "暂无待处理命令"}
                </span>
              </div>
              {request && (
                <span
                  className={
                    "approval-countdown tabular-nums" +
                    (remainingSeconds > 0 ? "" : " expired")
                  }
                >
                  {remainingSeconds > 0
                    ? `${remainingSeconds}s`
                    : "已超时"}
                </span>
              )}
              <button
                type="button"
                className="approval-dock-close"
                aria-label="收起审批"
                title="收起（稍后处理）"
                disabled={busy}
                onClick={dismiss}
              >
                <X size={15} />
              </button>
            </header>
            <div className="approval-dock-body">
              {request ? (
                <>
                  <div className="approval-target">
                    <span className="approval-badge">待人工审批</span>
                    {request.ai_review && (
                      <span className="approval-ai-decision">
                        AI{" "}
                        {aiDecisionLabels[request.ai_review.decision] ||
                          request.ai_review.decision}
                      </span>
                    )}
                    <span className="approval-host">
                      {request.server_name} · {request.username}@
                      {request.host}
                    </span>
                  </div>
                  <pre className="approval-code">{request.command}</pre>
                  <dl className="approval-meta">
                    <dt>工作目录</dt>
                    <dd className="mono">
                      {request.workdir || "默认目录"}
                    </dd>
                    <dt>风险等级</dt>
                    <dd>
                      {request.risk === "high"
                        ? "高（命中内置受保护规则）"
                        : request.risk === "protected"
                          ? "自定义受保护命令"
                          : "无法静态确认"}
                    </dd>
                  </dl>
                  {request.reason && (
                    <p className="approval-warning">{request.reason}</p>
                  )}
                  {request.justification && (
                    <div className="approval-request-note">
                      <span className="approval-request-label">申请说明</span>
                      <p>{request.justification}</p>
                    </div>
                  )}
                  {request.ai_review && (
                    <section className="approval-ai">
                      <div className="approval-ai-head">
                        <strong>AI 审批意见</strong>
                        <span className="tabular-nums">
                          {request.ai_review.model || "未调用模型"} ·{" "}
                          {request.ai_review.elapsed_display ||
                            `${request.ai_review.elapsed_ms}ms`}
                        </span>
                      </div>
                      <p>{request.ai_review.reason}</p>
                    </section>
                  )}
                  {request.matched_rules.length > 0 && (
                    <details className="approval-details">
                      <summary>
                        命中规则
                        <span>
                          {request.matched_rules.length} 条规则命中
                        </span>
                      </summary>
                      <div className="approval-rules">
                        <ul>
                          {request.matched_rules.map((rule, index) => (
                            <li
                              key={`${rule.source}-${rule.command}-${index}`}
                            >
                              <strong>
                                {ruleSourceLabels[rule.source] || rule.source}
                              </strong>
                              <code>
                                {rule.command}
                                {rule.argument ? ` ${rule.argument}` : ""}
                              </code>
                              <span>{rule.reason}</span>
                            </li>
                          ))}
                        </ul>
                        <p className="approval-note">
                          批准仅对上述原始命令执行一次。执行前仍会重新校验服务器配置、权限、只读模式和命令策略；无法覆盖任何拒绝。
                        </p>
                      </div>
                    </details>
                  )}
                  {error && (
                    <p className="error-inline" role="alert">
                      {error}
                    </p>
                  )}
                </>
              ) : (
                <div className="approval-empty">
                  <ShieldCheck size={22} />
                  <p>当受保护命令需要人工处理时，会在这里等待你的单次批准。</p>
                  {onOpenSettings && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        dismiss();
                        onOpenSettings();
                      }}
                    >
                      打开安全设置
                    </Button>
                  )}
                </div>
              )}
            </div>
            {request && (
              <footer className="approval-dock-foot">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void decide(false)}
                >
                  <Ban size={14} />
                  拒绝
                </Button>
                <Button
                  size="sm"
                  disabled={busy || Date.parse(request.expires_at) <= Date.now()}
                  onClick={() => void decide(true)}
                >
                  <Check size={14} />
                  {busy ? "处理中…" : "批准本次执行"}
                </Button>
              </footer>
            )}
          </section>,
          sshPortalContainer(),
        )
      : null;
  if (mode === "overlay") {
    // Frame-wide mode: no sidebar entry exists here, so an empty queue renders
    // nothing and a dismissed queue leaves a compact pill to reopen the dock.
    if (!requests.length) return null;
    if (open) return <>{dock}</>;
    return (
      <button
        type="button"
        className="approval-pill"
        aria-label={`命令审批，${requests.length} 条待处理`}
        title={`${requests.length} 条命令待审批`}
        onClick={() => {
          dismissed.current.clear();
          setOpen(true);
        }}
      >
        <ShieldCheck size={15} />
        <span>命令审批</span>
        <span className="approval-pill-count tabular-nums">
          {requests.length}
        </span>
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className={
          "nav-item approval-entry" + (requests.length ? " has-pending" : "")
        }
        aria-label="命令审批"
        aria-expanded={open}
        title={requests.length ? `${requests.length} 条命令待审批` : "命令审批"}
        onClick={() => {
          dismissed.current.clear();
          setOpen((value) => (value ? false : true));
        }}
      >
        <ShieldCheck size={17} />
        <span>命令审批</span>
        {requests.length > 0 && (
          <span className="nav-count tabular-nums">{requests.length}</span>
        )}
      </button>
      {dock}
    </>
  );
}
