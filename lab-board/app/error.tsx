'use client';

export default function ErrorPage({ reset }: { reset: () => void }) {
  return <main><h1>לא הצלחנו לקרוא את הלוח</h1><p>צריך לבדוק שיש אינטרנט, כי מסד הנתונים נמצא בענן.</p><button onClick={reset}>לנסות שוב</button></main>;
}
