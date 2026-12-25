"use client";
import { useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Button as BaseButton } from "@/design-system/ui/button";
import { Badge as BaseBadge } from "@/design-system/ui/badge";
import { Card as BaseCard } from "@/design-system/ui/card";
import { Input as BaseInput } from "@/design-system/ui/input";
import { Textarea as BaseTextarea } from "@/design-system/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/design-system/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/design-system/ui/table";
import { AgentLogo } from "@/design-system/agent-logo";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { Avatar } from "@/design-system/avatar";
import { AuthCard } from "@/design-system/auth-card";
import { Badge } from "@/design-system/badge";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { ChatMessage } from "@/design-system/chat-message";
import { Checklist, ChecklistItem } from "@/design-system/checklist";
import { Chip } from "@/design-system/chip";
import { ComparisonTable } from "@/design-system/comparison-table";
import { ConfirmDialog } from "@/design-system/confirm-dialog";
import { DataChart } from "@/design-system/data-chart";
import { DataTable } from "@/design-system/data-table";
import { EmailCapture } from "@/design-system/email-capture";
import { ExternalLink } from "@/design-system/external-link";
import { Eyebrow } from "@/design-system/eyebrow";
import { FeatureCard } from "@/design-system/feature-card";
import { Field } from "@/design-system/field";
import { HostCard } from "@/design-system/host-card";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { Logo } from "@/design-system/logo";
import { MetricCard } from "@/design-system/metric-card";
import { MetricCardGrid } from "@/design-system/metric-card-grid";
import { PageHeader } from "@/design-system/page-header";
import { PickerDialog } from "@/design-system/picker-dialog";
import { PlanCard } from "@/design-system/plan-card";
import { PlanCardGrid } from "@/design-system/plan-card-grid";
import { RowAction, RowActions } from "@/design-system/row-action";
import { SegmentedControl } from "@/design-system/segmented-control";
import { StatBlock } from "@/design-system/stat-block";
import { StatusChip } from "@/design-system/status-chip";
import { StatusLegend } from "@/design-system/status-legend";
import { StatusLight } from "@/design-system/status-light";
import { StepIndicator } from "@/design-system/step-indicator";
import { TabBar } from "@/design-system/tab-bar";
import { TabNav, TabNavItem } from "@/design-system/tab-nav";
import { Terminal } from "@/design-system/terminal";
import { Trash2 } from "lucide-react";
import { Textarea } from "@/design-system/textarea";
import { PreviewShell } from "@/app/_components/preview-shell";
import styles from "@/app/_components/narrow-shell.module.css";
const rows = [
  { name: "Atlas", state: "Ready" },
  { name: "Nova", state: "Draft" },
];
const columns: ColumnDef<(typeof rows)[number]>[] = [
  { accessorKey: "name", header: "Name" },
  { accessorKey: "state", header: "State" },
];
export default function Catalogue() {
  const [tab, setTab] = useState("components");
  const [segment, setSegment] = useState("all");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickedAgent, setPickedAgent] = useState("None");
  return (
    <PreviewShell
      className={styles.shell}
      title="Design system catalogue"
    >
      <Eyebrow number="01" trackingId="catalogue.eyebrow.base">
        Base primitives
      </Eyebrow>
      <BaseButton trackingId="catalogue.shadcn-button.example">
        Base button
      </BaseButton>
      <BaseBadge trackingId="catalogue.shadcn-badge.example">
        Base badge
      </BaseBadge>
      <BaseCard trackingId="catalogue.shadcn-card.example">Base card</BaseCard>
      <BaseInput
        trackingId="catalogue.shadcn-input.example"
        aria-label="Base input"
        placeholder="Base input"
      />
      <BaseTextarea
        trackingId="catalogue.shadcn-textarea.example"
        aria-label="Base textarea"
        placeholder="Base textarea"
      />
      <Table trackingId="catalogue.shadcn-table.example">
        <TableHeader>
          <TableRow>
            <TableHead>Base table</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>Cell</TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <Dialog>
        <DialogTrigger asChild>
          <Button trackingId="catalogue.button.dialog-trigger">
            Open dialog
          </Button>
        </DialogTrigger>
        <DialogContent trackingId="catalogue.shadcn-dialog.example">
          <DialogHeader>
            <DialogTitle>Catalogue dialog</DialogTitle>
            <DialogDescription>
              Bundled dialog primitive preview.
            </DialogDescription>
          </DialogHeader>
          <p>Dialog content</p>
          {/* It draws an h1, so it is shown here: the page keeps one. */}
          <PageHeader
            trackingId="catalogue.page-header.root"
            eyebrow="Reference"
            title="Every upstream primitive"
            description="Interactive visual verification surface."
          />
        </DialogContent>
      </Dialog>
      <Eyebrow number="02" trackingId="catalogue.eyebrow.design-system">
        Design system
      </Eyebrow>
      <Logo trackingId="catalogue.logo.example" />
      <Avatar name="Clawrium Admin" trackingId="catalogue.avatar.example" />
      <Button trackingId="catalogue.button.example">Button</Button>
      <Badge trackingId="catalogue.badge.example">Badge</Badge>
      <Card trackingId="catalogue.card.example">Card surface</Card>
      <Callout trackingId="catalogue.callout.example" title="Informational">
        Contextual state
      </Callout>
      <ChatMessage
        trackingId="catalogue.chat-message.example"
        role="assistant"
        sender="Clawrium"
      >
        Rendered message
      </ChatMessage>
      <Chip trackingId="catalogue.chip.example" state="ready" />
      <SegmentedControl
        trackingId="catalogue.segmented-control.example"
        label="Filter preview agents"
        value={segment}
        onValueChange={setSegment}
        options={[{ value: "all", label: "All", count: 2 }, { value: "ready", label: "Ready", count: 1 }]}
      />
      <FeatureCard trackingId="catalogue.feature-card.example" title="Feature">
        A meaningful feature description.
      </FeatureCard>
      <StatBlock
        trackingId="catalogue.stat-block.example"
        value="37"
        source="Registry"
      >
        primitives
      </StatBlock>
      <ComparisonTable
        trackingId="catalogue.comparison-table.example"
        rows={[
          ["Bundled", "Rebuilt"],
          ["Tracked", "Untracked"],
        ]}
      />
      <Terminal
        trackingId="catalogue.terminal.example"
        chrome
        title="clawrium"
        lines={[
          { prompt: true, text: "npm run verify:bundle" },
          { ok: true, text: "48 files verified" },
        ]}
      />
      <StatusChip
        trackingId="catalogue.status-chip.example"
        status="online"
        label="Online"
      />
      <StatusLight trackingId="catalogue.status-light.example" tone="green" />
      <StatusLegend
        trackingId="catalogue.status-legend.example"
        items={[
          { tone: "green", label: "Healthy" },
          { tone: "gray", label: "Unknown" },
        ]}
      />
      <AgentLogo trackingId="catalogue.agent-logo.example" kind="openai" />
      <AgentLogo trackingId="catalogue.agent-logo.pi" kind="pi" />
      <AgentLogo trackingId="catalogue.agent-logo.openrouter" kind="openrouter" />
      <AgentLogo trackingId="catalogue.agent-logo.claude" kind="claude-code" />
      <HostCard
        trackingId="catalogue.host-card.example"
        name="Preview host"
        kind="local"
        light="green"
        details={[{ label: "Status", value: "Available" }]}
        agents={[{ id: "one", name: "Atlas", kind: "openai", light: "green" }]}
      />
      <TabBar
        trackingId="catalogue.tab-bar.example"
        tabs={[
          { id: "components", label: "Components" },
          { id: "states", label: "States" },
        ]}
        value={tab}
        onValueChange={setTab}
      />
      <TabNav trackingId="catalogue.tab-nav.example">
        <TabNavItem
          href="/catalogue"
          active
          trackingId="catalogue.tab-nav.catalogue"
        >
          Catalogue
        </TabNavItem>
      </TabNav>
      <Field
        trackingId="catalogue.field.access-key"
        label="Access key"
        htmlFor="key"
      >
        <Input
          id="key"
          trackingId="catalogue.input.access-key"
          placeholder="Example input"
        />
      </Field>
      <KeyValueList trackingId="catalogue.key-value-list.example">
        <KeyValueItem label="Environment">Preview</KeyValueItem>
        <KeyValueItem label="Owner">Clawrium</KeyValueItem>
      </KeyValueList>
      <Textarea
        trackingId="catalogue.textarea.notes"
        aria-label="Notes"
        placeholder="Example textarea"
      />
      <EmailCapture
        trackingId="catalogue.email-capture.preview"
        cta="Preview"
        onSubmit={() => undefined}
      />
      <ActionList
        trackingId="catalogue.action-list.danger"
        title="Danger zone"
        tone="danger"
      >
        <ActionRow
          title="Remove preview data"
          description="This reference-only action demonstrates a destructive setting."
          action={<Button variant="destructive" trackingId="catalogue.action-list.remove">Remove</Button>}
        />
      </ActionList>
      <Button
        trackingId="catalogue.button.picker-trigger"
        onClick={() => setPickerOpen(true)}
      >
        Choose preview agent
      </Button>
      <p aria-live="polite">Selected: {pickedAgent}</p>
      <PickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        title="Choose preview agent"
        description="Search and select an agent for this reference preview."
        items={[
          { id: "atlas", label: "Atlas", detail: "Ready" },
          { id: "nova", label: "Nova", detail: "Draft" },
        ]}
        onPick={(id) => {
          setPickedAgent(id === "atlas" ? "Atlas" : "Nova");
          setPickerOpen(false);
        }}
        trackingId="catalogue.picker-dialog.example"
      />
      <StepIndicator
        trackingId="catalogue.step-indicator.example"
        steps={["Name", "Provider", "Review"]}
        current={1}
      />
      <MetricCardGrid trackingId="catalogue.metric-card-grid.example">
        <MetricCard
          trackingId="catalogue.metric-card.title-first"
          emphasis="title"
          title="Sandboxes"
          value="2 ready"
          detail="Preview data"
          help="A sandbox is a user space that agents run in."
          helpLabel="About sandboxes"
        />
        <MetricCard
          trackingId="catalogue.metric-card.value-first"
          title="Agents"
          value="4"
        />
      </MetricCardGrid>
      <Checklist trackingId="catalogue.checklist.example">
        <ChecklistItem title="Add a provider" detail="Done in this preview" done />
        <ChecklistItem title="Install on a host" />
      </Checklist>
      <PlanCardGrid trackingId="catalogue.plan-card-grid.example">
        <PlanCard
          trackingId="catalogue.plan-card.example"
          name="Preview plan"
          badge="Current"
          price="Free"
          audience="Reference only."
          features={["One sandbox", "One agent"]}
          actionLabel="Choose plan"
          current
        />
      </PlanCardGrid>
      <RowActions>
        <RowAction
          trackingId="catalogue.row-action.remove"
          icon={<Trash2 aria-hidden="true" />}
          label="Remove preview row"
          tone="destructive"
        />
      </RowActions>
      <ExternalLink
        trackingId="catalogue.external-link.repository"
        href="https://github.com/ric03uec/clawrium"
      >
        Project repository
      </ExternalLink>
      <Eyebrow number="03" trackingId="catalogue.eyebrow.data">
        Data
      </Eyebrow>
      <DataTable
        trackingId="catalogue.data-table.example"
        title="Preview agents"
        columns={columns}
        data={rows}
      />
      <DataChart
        trackingId="catalogue.data-chart.example"
        title="Activity"
        data={[
          { day: "Mon", runs: 3 },
          { day: "Tue", runs: 5 },
        ]}
        xKey="day"
        xLabel="Day"
        yLabel="Runs"
        series={[{ key: "runs", label: "Runs" }]}
      />
      <AuthCard
        trackingId="catalogue.auth-card.example"
        title="Sign in preview"
        subtitle="Visual-only, no authentication action"
      >
        <Field
          trackingId="catalogue.field.preview-email"
          label="Administrator email"
          htmlFor="email"
        >
          <Input
            id="email"
            trackingId="catalogue.input.preview-email"
            placeholder="admin@example.test"
          />
        </Field>
      </AuthCard>
      <Button
        trackingId="catalogue.button.confirm-trigger"
        onClick={() => setConfirmOpen(true)}
      >
        Open confirmation
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Catalogue confirmation"
        description="Bundled confirmation primitive preview."
        confirmLabel="Confirm"
        onConfirm={() => setConfirmOpen(false)}
        trackingId="catalogue.confirm-dialog.example"
      />
    </PreviewShell>
  );
}
