import { SketchBoard } from "@/components/sketch/SketchBoard";

export default async function SketchBoardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SketchBoard id={id} />;
}
