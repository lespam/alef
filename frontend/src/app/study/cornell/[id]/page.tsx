import { CornellEditor } from "@/components/study/CornellEditor";

export default async function CornellPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CornellEditor noteId={id} />;
}
