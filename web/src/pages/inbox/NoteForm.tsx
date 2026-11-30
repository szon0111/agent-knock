import { Save } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Panel } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { useApp } from "../../app/context";
import { OutcomeText, TEXT_AREA, type Outcome } from "../../ui/status";
import { messageOf } from "./errors";

export function NoteForm({ initial }: { initial: string }) {
  const { api } = useApp();
  const [note, setNote] = useState(initial);
  const [status, setStatus] = useState<Outcome>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api.setNote(note);
      setStatus({ text: "Saved.", ok: true });
    } catch (err) {
      setStatus({ text: messageOf(err), ok: false });
    }
  }

  return (
    <Panel title="Note">
      <form onSubmit={save} className="space-y-3">
        <label className="flex flex-col gap-1.5 font-semibold text-sm">
          Note for your agent (may appear in replies; no secrets)
          <textarea className={TEXT_AREA} maxLength={500} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <Button type="submit">
          <Save />
          Save note
        </Button>
        <OutcomeText outcome={status} />
      </form>
    </Panel>
  );
}
