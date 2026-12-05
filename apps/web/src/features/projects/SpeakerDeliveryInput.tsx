import { useEffect, useId, useState } from "react";
import { DeliverySchema } from "@studynarrator/core";
import styles from "./SpeakerDeliveryInput.module.css";

const DELIVERY_HELP =
  "Use up to 500 characters on one line, without | [ ] { }.";

/**
 * A speaker's default delivery (emotion or style). Edits stay local until the
 * field loses focus or Enter is pressed, so a value is only saved once it is
 * complete and valid. An empty field clears the delivery.
 */
export function SpeakerDeliveryInput({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string | null;
  onCommit: (delivery: string | null) => void;
}) {
  const [text, setText] = useState(value ?? "");
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();

  useEffect(() => {
    if (!editing) setText(value ?? "");
  }, [editing, value]);

  const commit = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setInvalid(false);
      setText("");
      if (value !== null) onCommit(null);
      return;
    }
    if (!DeliverySchema.safeParse(trimmed).success) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setText(trimmed);
    if (trimmed !== value) onCommit(trimmed);
  };

  return (
    <>
      <input
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        placeholder="e.g. calm, warm"
        maxLength={500}
        value={text}
        onFocus={() => setEditing(true)}
        onChange={(event) => {
          setText(event.target.value);
          setInvalid(false);
        }}
        onBlur={() => {
          setEditing(false);
          commit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
      />
      {invalid ? (
        <p id={errorId} className={styles.fieldError}>
          {DELIVERY_HELP}
        </p>
      ) : null}
    </>
  );
}
