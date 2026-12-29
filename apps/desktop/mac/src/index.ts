// The Mac module's entry point. Loading it does nothing: no window, helper,
// socket, file, login item or permission prompt. The app loads it only on a
// Mac, once the owner has turned Mac access on or already had it
// (mac-access.cjs).
export { createMacAccess } from "./app/createMacAccess";
export { createLocalAccess } from "./local/createLocalAccess";
export { handOffToLoginAgent, takeSilentUpdateMark, watchForCrashes } from "./app/launch";
