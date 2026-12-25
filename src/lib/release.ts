// NEXT_PUBLIC_* is fixed at export time so the GUI reports the release
// identity embedded in the server image that serves it.
export const releaseVersion = process.env.NEXT_PUBLIC_CLAWRIUM_VERSION ?? "26.12.6";
