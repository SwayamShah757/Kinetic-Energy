import styled, { createGlobalStyle } from "styled-components";

export const theme = {
  bg: "#0f1419",
  panel: "#171e26",
  panel2: "#1f2833",
  line: "#2b3642",
  text: "#e8edf2",
  muted: "#93a1b0",
  accent: "#4cc9f0",
  good: "#3ddc97",
  watch: "#f4b942",
  flag: "#ff5d73",
  info: "#8aa0b8",
};

export const GlobalStyle = createGlobalStyle`
  * { box-sizing: border-box; }
  body { margin: 0; background: ${theme.bg}; color: ${theme.text};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  button { font-family: inherit; }
`;

export const Page = styled.div`
  max-width: 1200px; margin: 0 auto; padding: 24px 20px 60px;
`;

export const Header = styled.header`
  display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; margin-bottom: 20px;
  h1 { margin: 0; font-size: 26px; letter-spacing: -0.5px; }
  span { color: ${theme.muted}; font-size: 14px; }
`;

export const Card = styled.section`
  background: ${theme.panel}; border: 1px solid ${theme.line}; border-radius: 14px;
  padding: 18px; margin-bottom: 16px;
  h2 { margin: 0 0 12px; font-size: 18px; }
  h3 { margin: 14px 0 8px; font-size: 15px; color: ${theme.muted}; font-weight: 600; }
`;

export const Row = styled.div`
  display: flex; gap: 12px; flex-wrap: wrap; align-items: ${(p) => p.$align || "center"};
`;

export const Grid = styled.div`
  display: grid; gap: 12px;
  grid-template-columns: repeat(auto-fit, minmax(${(p) => p.$min || 220}px, 1fr));
`;

export const Button = styled.button`
  background: ${(p) => (p.$primary ? theme.accent : theme.panel2)};
  color: ${(p) => (p.$primary ? "#06202b" : theme.text)};
  border: 1px solid ${(p) => (p.$primary ? theme.accent : theme.line)};
  border-radius: 10px; padding: 9px 14px; font-size: 14px; font-weight: 600; cursor: pointer;
  &:disabled { opacity: 0.45; cursor: not-allowed; }
  &:hover:not(:disabled) { filter: brightness(1.1); }
`;

export const DropZone = styled.label`
  display: block; border: 2px dashed ${(p) => (p.$over ? theme.accent : theme.line)};
  border-radius: 14px; padding: 26px; text-align: center; cursor: pointer; color: ${theme.muted};
  background: ${theme.panel2};
  strong { color: ${theme.text}; }
  input { display: none; }
`;

const statusColor = (s) => theme[s] || theme.info;

export const Badge = styled.span`
  display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: 12px; font-weight: 700;
  text-transform: uppercase; letter-spacing: 0.4px;
  color: #0b1015; background: ${(p) => statusColor(p.$status)};
`;

export const FlagCard = styled.div`
  background: ${theme.panel2}; border-left: 4px solid ${(p) => statusColor(p.$status)};
  border-radius: 10px; padding: 12px 14px;
  .title { display: flex; justify-content: space-between; gap: 8px; font-weight: 600; margin-bottom: 6px; }
  p { margin: 0; color: ${theme.muted}; font-size: 14px; line-height: 1.45; }
`;

export const Stat = styled.div`
  background: ${theme.panel2}; border-radius: 10px; padding: 12px 14px;
  .label { color: ${theme.muted}; font-size: 12px; text-transform: uppercase; letter-spacing: 0.4px; }
  .value { font-size: 22px; font-weight: 700; margin-top: 4px; }
  .sub { color: ${theme.muted}; font-size: 12px; margin-top: 2px; }
`;

export const Tabs = styled.div`
  display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0 16px;
`;

export const Tab = styled.button`
  background: ${(p) => (p.$active ? theme.accent : "transparent")};
  color: ${(p) => (p.$active ? "#06202b" : theme.muted)};
  border: 1px solid ${(p) => (p.$active ? theme.accent : theme.line)};
  border-radius: 999px; padding: 7px 14px; font-size: 14px; font-weight: 600; cursor: pointer;
`;

export const Table = styled.table`
  width: 100%; border-collapse: collapse; font-size: 13px;
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid ${theme.line}; }
  th { color: ${theme.muted}; font-weight: 600; }
`;

export const Muted = styled.p`
  color: ${theme.muted}; font-size: 14px; line-height: 1.5; margin: 6px 0;
`;

export const ErrorBox = styled.div`
  background: #3a1a22; border: 1px solid ${theme.flag}; color: #ffd6dc; padding: 10px 14px;
  border-radius: 10px; margin: 10px 0; white-space: pre-wrap; font-size: 14px;
`;

export const Choice = styled.div`
  flex: 1 1 300px; border: 2px solid ${(p) => (p.$selected ? theme.accent : theme.line)};
  background: ${theme.panel2}; border-radius: 12px; padding: 14px; cursor: pointer;
  h3 { margin: 0 0 6px; color: ${theme.text}; font-size: 16px; }
  p { margin: 0; color: ${theme.muted}; font-size: 13px; line-height: 1.45; }
`;

export const Field = styled.label`
  display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: ${theme.muted};
  input, select { background: ${theme.bg}; color: ${theme.text}; border: 1px solid ${theme.line};
    border-radius: 8px; padding: 7px 9px; font-size: 14px; }
`;

export const Input = styled.input`
  background: ${theme.bg}; color: ${theme.text}; border: 1px solid ${theme.line};
  border-radius: 8px; padding: 8px 10px; font-size: 14px;
`;
