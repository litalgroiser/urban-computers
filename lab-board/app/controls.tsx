'use client';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect } from 'react';
import { labAction } from './actions';

export function ActionButton({ action, id, part, label, quiet }: { action: 'finish' | 'arrived' | 'close'; id: string; part?: string; label: string; quiet?: boolean }) {
  const [refusal, submit, pending] = useActionState(labAction, null);
  return (
    <form action={submit} className="action">
      <input type="hidden" name="action" value={action} />
      <input type="hidden" name="id" value={id} />
      {part && <input type="hidden" name="part" value={part} />}
      <button className={quiet ? 'quiet' : undefined} disabled={pending}>{pending ? 'שומר…' : label}</button>
      {refusal && <p role="alert">{refusal}</p>}
    </form>
  );
}

/** New orders appear without a manual refresh. */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) router.refresh(); }, 20_000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
