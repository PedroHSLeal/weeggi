/**
 * The widget SDK: what third-party widgets get from weeggi, as
 * `import { Button, useWidgetSize } from "weeggi"` or through the factory
 * form `export default (sdk) => definition`.
 *
 * Keep this list small and stable: it is the public API (`apiVersion: 1`).
 */
export { Button } from "./ui/Button";
export { Modal } from "./ui/Modal";
export { Show } from "./ui/Show";
export { TextField, useFormFocus } from "./ui/TextField";
export { SPACING, TOKENS } from "./ui/tokens";
export { useTokens } from "./ui/theme";
export {
  useWidgetFocused,
  useWidgetKeyboard,
  useWidgetSize,
  useWidgetTopbar,
} from "./ui/WidgetContainer";
export { useShellModal } from "./ui/modalHost";
export { useWidgetBreakpoints } from "./hooks/useWidgetBreakpoints";
export { useWidgetStorage } from "./widgets/instance";
export type {
  RawSettings,
  WidgetAction,
  WidgetDefinition,
  WidgetProps,
  WidgetSettingsProps,
  WidgetSize,
} from "./widgets/types";

/** The widget API version this weeggi implements. */
export const API_VERSION = 1;
