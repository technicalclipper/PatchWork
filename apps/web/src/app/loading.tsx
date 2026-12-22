export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl animate-pulse" aria-busy="true" aria-label="Loading">
      <div className="h-7 w-48 rounded-md bg-surface-2" />
      <div className="mt-3 h-4 w-96 max-w-full rounded-md bg-surface-2" />
      <div className="mt-10 flex flex-col gap-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-[4.25rem] rounded-lg border border-line bg-surface" />
        ))}
      </div>
    </div>
  );
}
