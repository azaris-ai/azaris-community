import { azarisResolverRules } from "../shared/browser";

/** Agent Chrome's switch that keeps navigator.webdriver false (see launchChrome). */
export const NOT_WEBDRIVER = "--disable-blink-features=AutomationControlled";
/** Agent Chrome's switch that keeps Azaris's own pages from opening there (an agent could answer its own approvals). */
export const noAzaris = () => `--host-resolver-rules=${azarisResolverRules()}`;
