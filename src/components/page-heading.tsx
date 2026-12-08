export function PageHeading({ children }: { children: React.ReactNode }) {
  return (
    <h1 className="text-[28px] leading-tight text-balance font-semibold tracking-[-0.02em] max-sm:text-[24px]">
      {children}
    </h1>
  );
}
