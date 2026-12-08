export function PageHeading({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <h1
      id={id}
      className="text-[28px] leading-tight font-semibold tracking-[-0.02em] text-balance max-sm:text-[24px]"
    >
      {children}
    </h1>
  );
}
