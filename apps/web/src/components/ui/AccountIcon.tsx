export function AccountIcon({
  edit = false,
  size = edit ? 20 : 26,
}: {
  edit?: boolean;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {edit ? (
        <>
          <path d="m16 3 5 5-12 12-6 1 1-6Z" />
          <path d="m13 6 5 5" />
        </>
      ) : (
        <>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21v-2a8 8 0 0 1 16 0v2" />
        </>
      )}
    </svg>
  );
}
