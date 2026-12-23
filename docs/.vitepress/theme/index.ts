import TwoslashFloatingVue from '@shikijs/vitepress-twoslash/client';
import type { EnhanceAppContext } from 'vitepress';
import Theme from 'vitepress/theme';
import CategoryCards from './components/CategoryCards.vue';
import DemoCards from './components/DemoCards.vue';
import FeaturedCards from './components/FeaturedCards.vue';
import GeneverComparison from './components/GeneverComparison.vue';
import InfrastructureCards from './components/InfrastructureCards.vue';
import JuniperComparison from './components/JuniperComparison.vue';
import LamassuComparison from './components/LamassuComparison.vue';
import LeaseCacheComparison from './components/LeaseCacheComparison.vue';
import PackageCards from './components/PackageCards.vue';
import ProjectHeader from './components/ProjectHeader.vue';
import ProjectRelated from './components/ProjectRelated.vue';
import XeneverComparison from './components/XeneverComparison.vue';

import '@shikijs/vitepress-twoslash/style.css';

export default {
    extends: Theme,
    enhanceApp({ app }: EnhanceAppContext) {
        app.use(TwoslashFloatingVue);
        app.component('CategoryCards', CategoryCards);
        app.component('DemoCards', DemoCards);
        app.component('FeaturedCards', FeaturedCards);
        app.component('GeneverComparison', GeneverComparison);
        app.component('InfrastructureCards', InfrastructureCards);
        app.component('JuniperComparison', JuniperComparison);
        app.component('LamassuComparison', LamassuComparison);
        app.component('LeaseCacheComparison', LeaseCacheComparison);
        app.component('PackageCards', PackageCards);
        app.component('ProjectHeader', ProjectHeader);
        app.component('ProjectRelated', ProjectRelated);
        app.component('XeneverComparison', XeneverComparison);
    },
};
