import { createDarkTheme, createLightTheme, type BrandVariants, type Theme } from '@fluentui/react-components';

const iris: BrandVariants = {
  10: '#0e0b2d', 20: '#20194c', 30: '#2c2369', 40: '#352e8c',
  50: '#4139ad', 60: '#4941c3', 70: '#5048d4', 80: '#5b54e6',
  90: '#7169f3', 100: '#8984fa', 110: '#a39ffc', 120: '#b9b6ff',
  130: '#cbc9ff', 140: '#dcdcff', 150: '#eaeaff', 160: '#f5f5ff',
};

const light = createLightTheme(iris);
const dark = createDarkTheme(iris);

export const textSizes = ['normal', 'large', 'larger'] as const;
export type TextSize = typeof textSizes[number];

export function appTheme(night: boolean, size: TextSize): Theme {
  const step = textSizes.indexOf(size);
  const font = (base: number) => (base + step * 2) + 'px';
  return {
    ...(night ? dark : light),
    fontFamilyBase: '"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif',
    fontFamilyMonospace: '"Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace',
    fontSizeBase100: font(12), lineHeightBase100: font(18),
    fontSizeBase200: font(13), lineHeightBase200: font(20),
    fontSizeBase300: font(15), lineHeightBase300: font(23),
    fontSizeBase400: font(17), lineHeightBase400: font(25),
    fontSizeBase500: font(21), lineHeightBase500: font(29),
    fontSizeBase600: font(26), lineHeightBase600: font(34),
    borderRadiusSmall: '5px', borderRadiusMedium: '8px',
    borderRadiusLarge: '12px', borderRadiusXLarge: '16px',
    colorNeutralBackground1: night ? '#202331' : '#ffffff',
    colorNeutralBackground1Hover: night ? '#2c3041' : '#f1f3fb',
    colorNeutralBackground1Pressed: night ? '#35394e' : '#e7eaf6',
    colorNeutralBackground2: night ? '#242837' : '#f8f9fd',
    colorNeutralBackground3: night ? '#2e3345' : '#f0f2f9',
    colorNeutralBackground4: night ? '#3a4056' : '#e7eaf5',
    colorNeutralForeground1: night ? '#f3f4ff' : '#192039',
    colorNeutralForeground2: night ? '#d2d7eb' : '#424e68',
    colorNeutralForeground3: night ? '#b1b9d0' : '#5b6882',
    colorNeutralForeground4: night ? '#9da7c2' : '#68758c',
    colorNeutralStroke1: night ? '#49526d' : '#d5daea',
    colorNeutralStroke2: night ? '#373e53' : '#e3e7f1',
    colorNeutralStroke3: night ? '#31374a' : '#ecedf5',
    colorBrandBackground: night ? iris[70] : iris[80],
    colorBrandBackgroundHover: night ? iris[80] : iris[70],
    colorBrandBackgroundPressed: night ? iris[60] : iris[50],
    colorBrandBackground2: night ? '#33305c' : '#eeedff',
    colorBrandForeground1: night ? iris[120] : iris[60],
    colorBrandForeground2: night ? iris[130] : iris[60],
    colorBrandStroke1: night ? iris[110] : iris[80],
    colorBrandStroke2: night ? '#514e86' : '#cbcaff',
    colorCompoundBrandBackground: night ? '#7871e6' : iris[80],
    colorCompoundBrandForeground1: night ? iris[120] : iris[60],
  };
}
