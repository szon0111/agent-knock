import { useState, type FormEvent } from "react";
import { useApp } from "../../app/context";
import { messageOf } from "./errors";

export function NoteForm({ initial }: { initial: string }) {
  const { api } = useApp();
  const [note, setNote] = useState(initial);
  const [status, setStatus] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api.setNote(note);
      setStatus("Saved.");
    } catch (err) {
      setStatus(messageOf(err));
    }
  }

  return (
    <form onSubmit={save} className="space-y-2">
      <label className="flex flex-col text-sm font-semibold">
        Note for your agent (may appear in replies; no secrets)
        <textarea className="rounded border p-2 font-normal" maxLength={500} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="submit" className="rounded border px-3 py-1 text-sm">Save note</button>
      {status ? <p className="text-sm">{status}</p> : null}
    </form>
  );
}
