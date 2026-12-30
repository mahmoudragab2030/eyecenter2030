import { ClientOnly, createFileRoute } from '@tanstack/react-router';
import { lazy, Suspense } from 'react';

const PublicQueueDisplay = lazy(() => import('@/barada/PublicQueueDisplay'));

const TITLE = 'شاشة عرض انتظار المرضى — مركز برادة للعيون';
const DESCRIPTION = 'شاشة انتظار عامة تعرض أرقام الأدوار الحالية والقادمة فقط دون أي بيانات شخصية.';

export const Route = createFileRoute('/queue-display')({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: 'description', content: DESCRIPTION },
      { name: 'robots', content: 'noindex, nofollow' },
    ],
  }),
  component: QueueDisplayRoute,
});

function QueueDisplayRoute() {
  return (
    <ClientOnly fallback={<div className="min-h-screen bg-[#0B1F35]" />}>
      <Suspense fallback={<div className="min-h-screen bg-[#0B1F35]" />}>
        <PublicQueueDisplay />
      </Suspense>
    </ClientOnly>
  );
}
