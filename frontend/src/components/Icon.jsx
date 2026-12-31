// Line icons on a 24px grid. They take the size and colour of the text around them.
const PATHS = {
  back: <path d="M19 12H5M12 19l-7-7 7-7" />,
  close: <path d="M18 6 6 18M6 6l12 12" />,
  check: <path d="M20 6 9 17l-5-5" />,
  checks: <path d="M17 6 7 17l-5-5M22 9l-8.500 8.500-1.500-1.500" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="m21 21-4.900-4.900" /></>,
  phone: <path d="M22 16.920v3a2 2 0 0 1-2.180 2 19.790 19.790 0 0 1-8.630-3.070 19.500 19.500 0 0 1-6-6 19.790 19.790 0 0 1-3.070-8.670A2 2 0 0 1 4.110 2h3a2 2 0 0 1 2 1.720c.127.960.361 1.903.700 2.810a2 2 0 0 1-.450 2.110L8.090 9.910a16 16 0 0 0 6 6l1.270-1.270a2 2 0 0 1 2.110-.450c.907.339 1.850.573 2.810.700A2 2 0 0 1 22 16.920z" />,
  missed: <><path d="m23 1-6 6M17 1l6 6" /><path d="M22 16.920v3a2 2 0 0 1-2.180 2 19.790 19.790 0 0 1-8.630-3.070 19.500 19.500 0 0 1-6-6 19.790 19.790 0 0 1-3.070-8.670A2 2 0 0 1 4.110 2h3a2 2 0 0 1 2 1.720c.127.960.361 1.903.700 2.810a2 2 0 0 1-.450 2.110L8.090 9.910a16 16 0 0 0 6 6l1.270-1.270a2 2 0 0 1 2.110-.450c.907.339 1.850.573 2.810.700A2 2 0 0 1 22 16.920z" /></>,
  image: <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.500" cy="8.500" r="1.500" /><path d="m21 15-5-5L5 21" /></>,
  clip: <path d="m21.440 11.050-9.190 9.190a6 6 0 0 1-8.490-8.490l9.190-9.190a4 4 0 0 1 5.660 5.660l-9.200 9.190a2 2 0 0 1-2.830-2.830l8.490-8.480" />,
  gallery: <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />,
  file: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h5" /></>,
  mic: <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M19 11a7 7 0 0 1-14 0M12 18v4M8 22h8" /></>,
  send: <path d="M3.400 20.400 21 12 3.400 3.600 3.400 10l11 2-11 2z" fill="currentColor" />,
  play: <path d="M7 4v16l13-8z" fill="currentColor" />,
  pause: <path d="M8 5v14M16 5v14" strokeWidth="4" />,
  smile: <><circle cx="12" cy="12" r="10" /><path d="M8 14s1.500 2 4 2 4-2 4-2M9 9h.010M15 9h.010" /></>,
  zap: <path d="M13 2 3 14h9l-1 8 10-12h-9z" />,
  reply: <path d="m9 17-5-5 5-5M4 12h11a5 5 0 0 1 5 5v2" />,
  more: <path d="M5 12h.010M12 12h.010M19 12h.010" strokeWidth="3" />,
  copy: <><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>,
  edit: <path d="M17 3a2.830 2.830 0 1 1 4 4L7.500 20.500 2 22l1.500-5.500z" />,
  trash: <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6" />,
  pin: <path d="M12 17v5M9 3h6l-1 7 3.500 4H6.500L10 10z" />,
  bookmark: <path d="m19 21-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />,
  bell: <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.700 21a2 2 0 0 1-3.400 0" />,
  bellOff: <path d="M13.700 21a2 2 0 0 1-3.400 0M18.600 13A17.900 17.900 0 0 1 18 8M6.300 6.300A5.900 5.900 0 0 0 6 8c0 7-3 9-3 9h14M18 8a6 6 0 0 0-9.300-5M1 1l22 22" />,
  sliders: <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />,
  chat: <path d="M21 11.500a8.400 8.400 0 0 1-9 8.400 9 9 0 0 1-3.800-.9L3 21l1.900-5.200A8.400 8.400 0 0 1 12 3a8.500 8.500 0 0 1 9 8.500z" />,
  sparkle: <path d="M12 3l1.900 5.600a2 2 0 0 0 1.500 1.500L21 12l-5.600 1.900a2 2 0 0 0-1.500 1.500L12 21l-1.900-5.600a2 2 0 0 0-1.500-1.500L3 12l5.600-1.900a2 2 0 0 0 1.500-1.500z" />,
};

export default function Icon({ name, size = 20 }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
