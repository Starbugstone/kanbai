import { createApp } from 'vue';
import App from './App.vue';
import { createApiClient } from './api.js';
import { provideApi } from './composables/useApi.js';
import { createAppRouter } from './router.js';
import './styles/main.css';
import '@kanbai/markdown/markdown.css';

const app = createApp(App);
provideApi(app, createApiClient());
app.use(createAppRouter());
app.mount('#app');
