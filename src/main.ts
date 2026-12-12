import './styles.css';
import { AppShell } from './ui/AppShell';

const root = document.getElementById('app');
if (root) {
  new AppShell(root);
}
