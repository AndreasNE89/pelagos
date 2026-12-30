import './styles.css';
import { PelagosApp } from './ui/app';

const root = document.getElementById('app');
if (!root) {
  throw new Error('Missing #app mount container');
}

new PelagosApp(root);
