<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

interface LibraryReport {
    name: string;
    packageName: string;
    version: string;
    with: { packageName: string; version: string }[];
    unavailableOption: string | null;
    cells: { text: string }[];
}
interface Report {
    generatedAt: string;
    commit: string;
    settings: {
        instances: number;
        readsPerInstance: number;
        ttlMs: number;
        leaseMs: number;
        stampedeLeaseMs: number;
        pollMs: number;
        waitMs: number;
        stallMs: number;
    };
    rows: { id: string; title: string; description: string }[];
    libraries: LibraryReport[];
}

// The nightly `comparison-report.yml` workflow commits here. It is fetched by the browser, so that every deploy of the
// site doesn't have to carry it
const reportUrl =
    'https://raw.githubusercontent.com/JacobLey/leyman/refs/reports/comparison/lease-cache.json';

const report = ref<Report>();
const failed = ref(false);

onMounted(async () => {
    try {
        const response = await fetch(reportUrl);
        if (!response.ok) {
            throw new Error(`${response.status}`);
        }
        report.value = (await response.json()) as Report;
    } catch {
        failed.value = true;
    }
});

// The other packages a library's setup needs, such as its Valkey client
const setupOf = ({ with: others }: LibraryReport): string =>
    others.map(({ packageName, version }) => `${packageName} ${version}`).join(' and ');

const ranOn = computed(() => report.value && new Date(report.value.generatedAt).toUTCString());
</script>

<template>
    <p v-if="failed">
        The latest report couldn't be loaded. It is
        <a :href="reportUrl">available as JSON</a>.
    </p>
    <p v-else-if="!report">Loading the latest report…</p>
    <template v-else>
        <p>
            Last run {{ ranOn }}, at commit
            <a :href="`https://github.com/JacobLey/leyman/commit/${report.commit}`">
                <code>{{ report.commit.slice(0, 8) }}</code>
            </a>.
        </p>

        <h2>Libraries</h2>
        <ul>
            <li v-for="library in report.libraries" :key="library.name">
                <a :href="`https://www.npmjs.com/package/${library.packageName}`">{{ library.name }}</a>
                {{ library.version }}, with {{ setupOf(library) }}.
                <template v-if="library.unavailableOption">
                    With Valkey down: <code>{{ library.unavailableOption }}</code>.
                </template>
                <template v-else>Has no option for Valkey being down.</template>
            </li>
        </ul>
        <p>
            lease-cache runs with <code>leaseMs: {{ report.settings.leaseMs }}</code> (and
            <code>{{ report.settings.stampedeLeaseMs }}</code> in the stampede, longer than its load is held
            back), <code>pollMs: {{ report.settings.pollMs }}</code> and
            <code>waitMs: {{ report.settings.waitMs }}</code>, and every library caches for
            {{ report.settings.ttlMs / 1000 }} seconds. A promise still pending after
            {{ report.settings.stallMs / 1000 }} seconds is reported as such.
        </p>

        <h2>Results</h2>
        <p>Hover over a scenario to see what it does.</p>
        <table>
            <thead>
                <tr>
                    <th>Scenario</th>
                    <th v-for="library in report.libraries" :key="library.name">{{ library.name }}</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="(row, index) in report.rows" :key="row.id">
                    <td :title="row.description">{{ row.title }}</td>
                    <td v-for="library in report.libraries" :key="library.name">
                        {{ library.cells[index]!.text }}
                    </td>
                </tr>
            </tbody>
        </table>

        <h2>Scenarios</h2>
        <dl>
            <template v-for="row in report.rows" :key="row.id">
                <dt>{{ row.title }}</dt>
                <dd>{{ row.description }}</dd>
            </template>
        </dl>
    </template>
</template>
