import { mount } from 'svelte';
import '../../assets/style.css';
import App from './App.svelte';

mount(App, { target: document.getElementById('app')! });
