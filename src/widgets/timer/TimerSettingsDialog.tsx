import { useState } from "react";
import { Button } from "../../ui/Button";
import { Modal } from "../../ui/Modal";
import { TextField, useFormFocus } from "../../ui/TextField";
import { SPACING, TOKENS } from "../../ui/tokens";
import type { WidgetSettingsProps } from "../types";
import {
  resolveTimerConfig,
  type PomodoroConfig,
  type TimerSettings,
} from "./config";

const NUMBER_FIELDS: { key: keyof PomodoroConfig; label: string }[] = [
  { key: "pomodoro", label: "Focus (minutes)" },
  { key: "shortBreak", label: "Short break (minutes)" },
  { key: "longBreak", label: "Long break (minutes)" },
  {
    key: "longBreakInterval",
    label: "Long break after every N focus sessions",
  },
];

const MAX_TITLE = 30;

/**
 * The timer's settings (`≡`). An empty duration uses the command-line
 * default (`-p/-s/-l/-i`), shown as the placeholder.
 */
export function TimerSettingsDialog({
  scope,
  settings,
  save,
  close,
}: WidgetSettingsProps<TimerSettings>) {
  const defaults = resolveTimerConfig({});
  const [title, setTitle] = useState(settings.title ?? "");
  const [numbers, setNumbers] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      NUMBER_FIELDS.map(({ key }) => [key, settings[key]?.toString() ?? ""]),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = () => {
    const next: TimerSettings = {};
    const problems: Record<string, string> = {};

    const trimmed = title.trim();
    if (trimmed) next.title = trimmed.slice(0, MAX_TITLE);

    for (const { key } of NUMBER_FIELDS) {
      const text = numbers[key]!.trim();
      if (text === "") continue;
      const value = Number(text);
      if (!Number.isInteger(value) || value <= 0) {
        problems[key] = "Must be a whole number above 0";
      } else {
        next[key] = value;
      }
    }

    setErrors(problems);
    if (Object.keys(problems).length === 0) save(next);
  };

  const form = useFormFocus(NUMBER_FIELDS.length + 1, submit);

  return (
    <Modal title={scope === "global" ? "Timer defaults" : "Timer settings"}>
      <TextField
        label="Title"
        value={title}
        placeholder="Timer"
        maxLength={MAX_TITLE}
        focused={form.index === 0}
        onFocus={() => form.focus(0)}
        onChange={setTitle}
        onSubmit={form.next}
      />
      {NUMBER_FIELDS.map(({ key, label }, i) => (
        <TextField
          key={key}
          label={label}
          value={numbers[key]!}
          placeholder={`${defaults[key]} (default)`}
          maxLength={4}
          focused={form.index === i + 1}
          onFocus={() => form.focus(i + 1)}
          onChange={(value) => setNumbers((n) => ({ ...n, [key]: value }))}
          onSubmit={form.next}
          error={errors[key]}
        />
      ))}
      <text
        fg={TOKENS.text.muted}
        content="Tab moves between fields. A running timer uses new durations from its next stage."
      />
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="Cancel" onPress={close} />
        <Button label="Save" variant="primary" onPress={submit} />
      </box>
    </Modal>
  );
}
