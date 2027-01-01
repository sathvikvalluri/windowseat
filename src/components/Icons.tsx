const paths = {
  play: "M6 3.5v13l11-6.5z",
  pause: "M5.5 3.5h3.4v13H5.5zM11.1 3.5h3.4v13h-3.4z",
  back: "M15.5 4v12L7 10zM4.5 4h2v12h-2z",
  next: "M4.5 4v12L13 10zM13.5 4h2v12h-2z",
};

export const Icon = ({ name, size = 20 }: { name: keyof typeof paths; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor" aria-hidden><path d={paths[name]} /></svg>
);
