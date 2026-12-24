// The page frame's parts that go into the bundle's top bar and footer slots:
// "Home / Section", and the project's links with the release version.
import { releaseVersion } from "@/lib/release";
import { PendingIcon } from "./icon";

const dashboard = "/dashboard";
const external = { target: "_blank", rel: "noreferrer noopener" };
const github = "https://github.com/ric03uec/clawrium";
const docs = "https://ric03uec.github.io/clawrium/";
const discord = "https://discord.gg/KzPuSxgQ98";

export function Crumbs({ section }: { section: string }) {
  return (
    <span className="frame-crumbs">
      <a href={dashboard}>Home</a>
      <span aria-hidden="true" className="frame-slash">/</span>
      <span className="frame-section">{section}</span>
    </span>
  );
}

// Icons with their names; on narrow screens the names are only read aloud.
export function TopbarLinks() {
  return (
    <span className="frame-links">
      <a href={github} {...external}>
        <PendingIcon name="github" size={14} trackingId="frame.icon.github" />
        <span className="max-[640px]:sr-only">GitHub</span>
      </a>
      <a href={docs} {...external}>
        <PendingIcon name="book" size={14} trackingId="frame.icon.docs" />
        <span className="max-[640px]:sr-only">Docs</span>
      </a>
      <a href={discord} {...external}>
        <PendingIcon name="discord" size={14} trackingId="frame.icon.discord" />
        <span className="max-[640px]:sr-only">Discord</span>
      </a>
      <span className="frame-version max-[640px]:hidden">v{releaseVersion}</span>
    </span>
  );
}

export const footerLinks = (
  <>
    <a href={github} {...external}>GitHub</a>
    <a href={docs} {...external}>Docs</a>
    <a href={discord} {...external}>Discord</a>
    <span className="frame-version">v{releaseVersion}</span>
  </>
);
