<script setup lang="ts">
import { featured, packageLink } from '../registry.js';
import Cards from './Cards.vue';

const cards = featured.map(({ slug, line }) => {
    const { text, link } = packageLink(slug);
    return { title: text, link, details: line };
});
</script>

<template>
    <Cards :cards="cards" />
</template>
