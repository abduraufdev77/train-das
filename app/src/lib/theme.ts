import { Platform, StyleSheet } from 'react-native';

/** The train-das web app's palette (web/src/index.css), so phone and web look alike. */
export const C = {
  brand: '#0f3b34',
  teal: '#0f7a6c',
  amber: '#f2a516',
  amberInk: '#6b4500',
  amberSoft: '#fdf3df',
  ink: '#14201c',
  muted: '#66756f',
  line: '#e3e8e6',
  surface: '#ffffff',
  bg: '#f2f5f4',
  soft: '#eef3f1',
  red: '#d23a30',
  redSoft: '#fbe9e7',
  blue: '#2e6bb0',
  green: '#1f9d57',
  greenSoft: '#e5f4ec',
};

/** Numbers in a narrow bold face, as Saira Condensed on the web. */
export const NUM = Platform.select({ android: 'sans-serif-condensed', default: undefined });

export const shadow = {
  shadowColor: '#10201c',
  shadowOpacity: 0.12,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 4 },
  elevation: 3,
};

export const ui = StyleSheet.create({
  page: { flex: 1, backgroundColor: C.bg },
  body: { padding: 14, gap: 10, paddingBottom: 28 },
  card: { backgroundColor: C.surface, borderRadius: 16, padding: 14, ...shadow },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  grow: { flex: 1 },
  lbl: { fontSize: 11, fontWeight: '600', letterSpacing: 0.7, textTransform: 'uppercase', color: C.muted },
  hint: { color: C.muted, fontSize: 13.5, lineHeight: 19 },
  eyebrow: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase', color: C.teal },
  h1: { fontSize: 24, fontWeight: '700', color: C.ink },
  h2: { fontSize: 17, fontWeight: '700', color: C.ink },
  text: { fontSize: 15, color: C.ink },
  num: { fontFamily: NUM, fontWeight: '700', color: C.ink, fontVariant: ['tabular-nums'] },
  input: {
    backgroundColor: C.bg, borderRadius: 12, borderWidth: 1, borderColor: C.line,
    paddingHorizontal: 14, paddingVertical: 11, fontSize: 16, color: C.ink,
  },
  primary: {
    backgroundColor: C.brand, borderRadius: 12, paddingVertical: 15, paddingHorizontal: 18,
    alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8,
  },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  secondary: {
    backgroundColor: C.soft, borderRadius: 12, paddingVertical: 13, paddingHorizontal: 16,
    alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8,
  },
  secondaryText: { color: C.brand, fontSize: 15, fontWeight: '700' },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.45 },
  divider: { height: 1, backgroundColor: C.line },
});
