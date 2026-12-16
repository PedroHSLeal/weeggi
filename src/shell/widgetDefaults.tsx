import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { saveSettings, SETTINGS_VERSION } from "../services/settings-file";
import type { RawSettings } from "../widgets/types";
import { globalOverrides, type WidgetDefaults } from "../widgets/settings";

type Store = {
  /** Global defaults per widget type. */
  defaults: WidgetDefaults;
  /** Sets the global defaults of `type` from its full settings. */
  setDefaults: (type: string, settings: RawSettings) => void;
  /** Back to the widget's own defaults. */
  resetDefaults: (type: string) => void;
};

const EMPTY: WidgetDefaults = {};

const WidgetDefaultsContext = createContext<Store>({
  defaults: EMPTY,
  setDefaults: () => {},
  resetDefaults: () => {},
});

/** Debounce for settings.json writes. */
const SAVE_DELAY_MS = 300;

let flushPending: (() => Promise<void>) | null = null;

/** Writes a pending settings.json change now (called on exit). */
export async function flushWidgetDefaults(): Promise<void> {
  await flushPending?.();
}

/**
 * Holds the global widget defaults and saves them to `savePath`
 * (debounced) after every change. Without a `savePath` nothing is saved.
 */
export function WidgetDefaultsProvider({
  initial = EMPTY,
  savePath = null,
  children,
}: {
  initial?: WidgetDefaults;
  savePath?: string | null;
  children: ReactNode;
}) {
  const [defaults, setAll] = useState(initial);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!savePath) return;

    let pending = true;
    const write = async () => {
      if (!pending) return;
      pending = false;
      await saveSettings(savePath, {
        version: SETTINGS_VERSION,
        widgets: defaults,
      }).catch(() => {
        // A failed write must not crash the UI; the next change retries.
      });
    };
    const timer = setTimeout(write, SAVE_DELAY_MS);
    flushPending = write;
    return () => clearTimeout(timer);
  }, [defaults, savePath]);

  const setDefaults = useCallback((type: string, settings: RawSettings) => {
    const stored = globalOverrides(type, settings);
    setAll(({ [type]: _, ...rest }) =>
      Object.keys(stored).length > 0 ? { ...rest, [type]: stored } : rest,
    );
  }, []);

  const resetDefaults = useCallback((type: string) => {
    setAll(({ [type]: _, ...rest }) => rest);
  }, []);

  const value = useMemo(
    () => ({ defaults, setDefaults, resetDefaults }),
    [defaults, setDefaults, resetDefaults],
  );
  return (
    <WidgetDefaultsContext value={value}>{children}</WidgetDefaultsContext>
  );
}

export function useWidgetDefaults(): Store {
  return useContext(WidgetDefaultsContext);
}
