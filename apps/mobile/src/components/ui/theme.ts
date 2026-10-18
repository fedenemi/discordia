/** Platform presentation tokens matching the Web community-workspace palette.
 * Native styles remain in Mobile: Shared owns business behavior, not rendering.
 */
export const theme = {
  colors: {
    background: '#0C0D16',
    surface: '#151722',
    raised: '#1C1F2E',
    hover: '#25293B',
    input: '#10121C',
    border: '#2C3044',
    text: '#F7F8FA',
    muted: '#A9AEC4',
    brand: '#7D84FF',
    action: '#5B63F6',
    actionHover: '#6B72FF',
    brandSoft: '#262842',
    lounge: '#1B1C35',
    accentBorder: '#43456C',
    danger: '#FFB0BD',
    success: '#9EE6BD',
  },
  radius: { control: 12, card: 20 },
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 },
} as const;
