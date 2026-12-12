import { createApp } from 'vue';
import App from './App.vue';
import { createRoom, provideRoom } from './room.js';
import './styles.css';

const app = createApp(App);
provideRoom(app, createRoom());
app.mount('#app');
