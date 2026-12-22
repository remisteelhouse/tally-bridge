"use client";
import { useEffect, useRef, useState } from "react";
/** Draws the pages itself: browsers' own PDF viewers don't work inside pages on phones. */
export function PdfView({ url }: { url: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    let gone = false, free = () => {};
    void (async () => {
      try {
        const [{ getDocumentProxy }, res] = await Promise.all([import("unpdf"), fetch(url)]);
        if (!res.ok) throw new Error(String(res.status));
        const pdf = await getDocumentProxy(new Uint8Array(await res.arrayBuffer()));
        free = () => void pdf.loadingTask.destroy();
        if (gone) return free();
        for (let n = 1; n <= pdf.numPages; n++) {
          const page = await pdf.getPage(n);
          // Drawn at twice the column width so it stays sharp when zoomed.
          const viewport = page.getViewport({ scale: 1400 / page.getViewport({ scale: 1 }).width });
          const canvas = document.createElement("canvas");
          canvas.width = viewport.width; canvas.height = viewport.height;
          canvas.className = "block w-full border-b border-line"; canvas.setAttribute("role", "img"); canvas.setAttribute("aria-label", `Original PDF, page ${n}`);
          await page.render({ canvas, viewport } as never).promise;
          if (gone) return;
          box.current?.append(canvas);
          setState("ready");
        }
      } catch (e) { if (!gone) { console.warn("PDF preview failed", e); setState("failed"); } }
    })();
    const el = box.current;
    return () => { gone = true; free(); el?.replaceChildren(); };
  }, [url]);
  return <div className="h-full overflow-auto">
    <div className="flex justify-end border-b border-line px-3 py-1.5"><a href={url} target="_blank" rel="noreferrer" className="text-sm font-semibold text-navy hover:underline">Open PDF</a></div>
    {state !== "ready" && <p role="status" className="p-6 text-center text-mute">{state === "loading" ? "Loading PDF" : "The preview couldn't be shown. Use Open PDF."}</p>}
    <div ref={box} />
  </div>;
}
