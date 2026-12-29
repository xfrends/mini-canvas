/** The colors of the web app (src/styles/app.css). */
import { useColorScheme } from 'react-native';

const light = { bg: '#f4f4f1', panel: '#ffffff', line: '#d5d4ce', text: '#1f1f1c', muted: '#68665f', accent: '#2f5fd0', accentText: '#ffffff', danger: '#b03426' };
const dark: typeof light = { bg: '#17181a', panel: '#1f2023', line: '#43454b', text: '#ececea', muted: '#a6a6ac', accent: '#6b93f5', accentText: '#0f1420', danger: '#ee8277' };

export type Theme = typeof light;
export const useTheme = (): Theme => (useColorScheme() === 'dark' ? dark : light);
