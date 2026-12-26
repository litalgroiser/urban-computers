'use server';
import { revalidatePath } from 'next/cache';
import { query } from '../lib/db';

const SQL = {
  finish: 'select urban.advance_step($1::uuid)',
  arrived: 'select urban.parts_arrived($1::uuid, $2::uuid)',
  close: 'select urban.close_build($1::uuid)',
} as const;

/** Runs one lab action. The database decides, and its refusal is shown as is. */
export async function labAction(_previous: string | null, form: FormData): Promise<string | null> {
  const action = form.get('action');
  const id = form.get('id');
  const part = form.get('part');
  if (typeof id !== 'string' || (action !== 'finish' && action !== 'arrived' && action !== 'close')) return 'הפעולה לא מוכרת.';
  try {
    await query(SQL[action], action === 'arrived' ? [id, typeof part === 'string' && part ? part : null] : [id]);
  } catch (e) {
    const error = e as { code?: string; message: string };
    if (error.code === 'P0001') return `${error.message}.`;
    console.error('lab action failed', action, error.code, error.message);
    return 'הפעולה לא נשמרה. צריך לנסות שוב.';
  }
  revalidatePath('/');
  return null;
}
