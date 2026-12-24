/**
 * Canonical list of i7n/ui primitive component ids.
 * Each primitive's source file emits `data-i7n-component="<id>"` on its root element.
 * If you add a primitive, add its id here — guardrail scripts validate against this set.
 */
export const PRIMITIVE_IDS = [
  // shadcn layer
  "shadcn-button",
  "shadcn-badge",
  "shadcn-card",
  "shadcn-input",
  "shadcn-dialog",
  "shadcn-table",
  "shadcn-textarea",
  // Iteration design-system layer
  "icon",
  "button",
  "badge",
  "card",
  "callout",
  "chat-message",
  "chip",
  "logo",
  "eyebrow",
  "input",
  "textarea",
  "email-capture",
  "feature-card",
  "stat-block",
  "comparison-table",
  "terminal",
  "status-chip",
  "status-light",
  "status-legend",
  "agent-logo",
  "page-header",
  "host-card",
  "tab-bar",
  "tab-nav",
  "brand",
  "field",
  "auth-card",
  "app-shell",
  "avatar",
  "segmented-control",
  "key-value-list",
  "confirm-dialog",
  "plan-card",
  "plan-card-grid",
  "action-list",
  "picker-dialog",
  "row-action",
  "metric-card",
  "metric-card-grid",
  "checklist",
  "external-link",
  "step-indicator",
  // data
  "data-table",
  "data-chart",
] as const;

export type PrimitiveId = (typeof PRIMITIVE_IDS)[number];

/** Component files inside this directory considered track-worthy. Used by the ESLint rule. */
export const TRACK_WORTHY_IMPORT_PREFIX = "@/design-system/";
