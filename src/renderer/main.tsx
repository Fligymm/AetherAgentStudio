import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installChineseLocalization } from './i18n-zh';
import './styles.css';

installChineseLocalization();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
