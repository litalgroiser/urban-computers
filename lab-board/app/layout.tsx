import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = { title: 'לוח המעבדה, אורבן מחשבים' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="he" dir="rtl">
      <body>
        <div className="bar">
          <p className="logo"><img src="/brand/logo-mark.svg" alt="" width={38} height={38} /><strong>אורבן <span>מחשבים</span></strong></p>
          <p className="where">לוח המעבדה</p>
        </div>
        {children}
      </body>
    </html>
  );
}
