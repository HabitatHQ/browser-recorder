import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type RedactionOptions, normalizeRedactionOptions } from "@browser-recorder/core";
import { useEffect, useState } from "react";

export function RedactionOptionsControl({
  value,
  onChange,
  idPrefix,
}: {
  value: RedactionOptions;
  onChange: (value: RedactionOptions) => void;
  idPrefix: string;
}) {
  const [suffixText, setSuffixText] = useState(String(value.suffixLength));

  useEffect(() => {
    setSuffixText(String(value.suffixLength));
  }, [value.suffixLength]);

  const commitSuffix = () => {
    const next = normalizeRedactionOptions({
      ...value,
      suffixLength: suffixText.trim() ? Number(suffixText) : value.suffixLength,
    });
    setSuffixText(String(next.suffixLength));
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${idPrefix}-format`}>Redaction format</Label>
      <select
        id={`${idPrefix}-format`}
        className="rounded-md border border-input bg-background px-3 py-2 text-sm"
        value={value.mode}
        onChange={(e) => onChange(normalizeRedactionOptions({ ...value, mode: e.target.value }))}
      >
        <option value="replace">Replace with [REDACTED]</option>
        <option value="suffix">Keep a visible suffix</option>
        <option value="digest">Keyed digest</option>
      </select>
      {value.mode === "suffix" && (
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${idPrefix}-suffix`}>Visible suffix characters</Label>
          <Input
            id={`${idPrefix}-suffix`}
            type="number"
            min={1}
            max={16}
            step={1}
            value={suffixText}
            onChange={(e) => {
              const text = e.target.value;
              setSuffixText(text);
              const length = Number(text);
              if (text.trim() && Number.isInteger(length) && length >= 1 && length <= 16) {
                onChange({ ...value, suffixLength: length });
              }
            }}
            onBlur={commitSuffix}
            className="max-w-24"
          />
          <p className="text-xs text-muted-foreground">
            Reveals the last 1–16 characters. Values no longer than the chosen suffix stay fully
            redacted.
          </p>
        </div>
      )}
      {value.mode === "digest" && (
        <p className="text-xs text-muted-foreground">
          Equal available values share a keyed identifier within a capture or export. Separate
          captures use fresh keys; keys are not included in reports.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Already-discarded text cannot be recovered. These formats do not change screenshot pixels or
        session replay masking.
      </p>
    </div>
  );
}
