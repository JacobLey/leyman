<script setup lang="ts">
import { categories, categoryId, packageLink, packagesIn, readmePackagesIn } from '../registry.js';
import Cards from './Cards.vue';

const onHomePage = (pkg: { readonly onHomePage?: false }): boolean => pkg.onHomePage !== false;

const cards = categories.map(category => ({
    title: category,
    link: `/packages/#${categoryId(category)}`,
    links: [
        ...packagesIn(category)
            .filter(onHomePage)
            .map(({ slug }) => packageLink(slug)),
        ...readmePackagesIn(category)
            .filter(onHomePage)
            .map(({ name, readme }) => ({ text: name, link: readme })),
    ],
}));
</script>

<template>
    <Cards :cards="cards" />
</template>
