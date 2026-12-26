import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = { title: 'לוח המעבדה, אורבן מחשבים' };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="he" dir="rtl"><body>{children}</body></html>;
}
