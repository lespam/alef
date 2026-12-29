import { Suspense } from "react";

import { WritingStudio } from "@/components/writing/WritingStudio";

export default async function WriteMapPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense>
      <WritingStudio mapId={id} />
    </Suspense>
  );
}
