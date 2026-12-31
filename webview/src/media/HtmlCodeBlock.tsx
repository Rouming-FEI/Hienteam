import { useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { CodeCard } from "../chat/CodeCard";
import { HtmlPreview } from "./HtmlPreview";
import { detectHtmlFeatures, type HtmlPreviewMode } from "./htmlPreviewPolicy";

export function HtmlCodeBlock({
  lang,
  source,
  streaming = false,
  preProps,
  children,
}: {
  lang: string;
  source: string;
  streaming?: boolean;
  preProps?: ComponentProps<"pre">;
  children: ReactNode;
}) {
  const [mode, setMode] = useState<"source" | "preview">("preview");
  const [jsMode, setJsMode] = useState<HtmlPreviewMode>("static");
  const features = useMemo(() => detectHtmlFeatures(source), [source]);
  const showingPreview = mode === "preview" && !streaming;
  const jsOn = jsMode === "interactive";

  const label = streaming
    ? `${lang.toLowerCase()} · 生成中…`
    : showingPreview && features.hasExternalRefs
      ? `${lang.toLowerCase()} · 已阻止外部链接`
      : lang.toLowerCase();

  return (
    <CodeCard
      label={label}
      lang={lang}
      source={source}
      className="html-code-card"
      actions={
        !streaming ? (
          <>
            {showingPreview && features.hasScripts && (
              <button
                type="button"
                className={`code-card-btn code-card-js${jsOn ? " is-on" : ""}`}
                aria-pressed={jsOn}
                title={jsOn ? "沙盒中已启用 JavaScript，点击停用" : "在沙盒中运行 JavaScript"}
                onClick={() => setJsMode((m) => (m === "interactive" ? "static" : "interactive"))}
              >
                {jsOn ? "JS 已启用" : "运行 JS"}
              </button>
            )}
            <div className="code-card-seg" role="group" aria-label="HTML 查看模式">
              <button
                type="button"
                className={`code-card-btn${showingPreview ? " active" : ""}`}
                aria-pressed={showingPreview}
                onClick={() => setMode("preview")}
              >
                预览
              </button>
              <button
                type="button"
                className={`code-card-btn${!showingPreview ? " active" : ""}`}
                aria-pressed={!showingPreview}
                onClick={() => setMode("source")}
              >
                源码
              </button>
            </div>
          </>
        ) : undefined
      }
    >
      {showingPreview ? (
        <HtmlPreview
          input={{ kind: "snippet", source }}
          mode={jsMode}
          onModeChange={setJsMode}
          hideBanner
          compact
          title="HTML 片段预览"
        />
      ) : (
        <pre
          {...preProps}
          className={
            preProps?.className ? `code-card-source ${preProps.className}` : "code-card-source"
          }
        >
          {children}
        </pre>
      )}
    </CodeCard>
  );
}
