<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

interface LibraryReport {
    name: string;
    packageName: string | null;
    version: string;
    with: { packageName: string; version: string }[];
    setup: string;
    server: string | null;
    ran: boolean;
    cells: { text: string; ran: boolean }[];
}
interface Report {
    generatedAt: string;
    commit: string;
    settings: {
        smallDocuments: number;
        scaledDocuments: number;
        searchPersonas: number[];
        searchWords: number;
        searchLimit: number;
    };
    rows: { id: string; title: string; description: string; tested: string | null }[];
    libraries: LibraryReport[];
}

// The nightly `comparison-report.yml` workflow commits here. It is fetched by the browser, so that every deploy of the
// site doesn't have to carry it
const reportUrl =
    'https://raw.githubusercontent.com/JacobLey/leyman/refs/reports/comparison/lamassu.json';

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

// An image's name and tag, without its digest
const imageOf = (server: string): string => server.split('@')[0]!;

// The other packages a library's setup needs, such as its driver
const setupOf = ({ with: others }: LibraryReport): string =>
    others.map(({ packageName, version }) => `${packageName} ${version}`).join(', ');

const ranOn = computed(() => report.value && new Date(report.value.generatedAt).toUTCString());
const count = (value: number): string => value.toLocaleString('en-US');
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
            </a>. The behaviour cases ran on {{ count(report.settings.smallDocuments) }} documents, and the
            search and cost cases on {{ count(report.settings.scaledDocuments) }}.
        </p>

        <h2>Libraries</h2>
        <ul>
            <li v-for="library in report.libraries" :key="library.name">
                <a
                    v-if="library.packageName"
                    :href="`https://www.npmjs.com/package/${library.packageName}`"
                    >{{ library.name }}</a
                >
                <template v-else>{{ library.name }}</template>
                {{ library.packageName ? library.version : `(Postgres ${library.version.split(' ')[0]})` }}<template
                    v-if="library.with.length > 0"
                    >, with {{ setupOf(library) }}</template
                ><template v-if="library.server">, against <code>{{ imageOf(library.server) }}</code></template
                >. {{ library.setup }}
                <strong v-if="!library.ran">Not run in this report.</strong>
            </li>
        </ul>

        <h2>Results</h2>
        <p>
            Hover over a case to see what it does. A cell in italics is a note on why the library has nothing to
            run for that case, not a result.
        </p>
        <div class="lamassu-comparison">
            <table>
                <thead>
                    <tr>
                        <th>Case</th>
                        <th v-for="library in report.libraries" :key="library.name">{{ library.name }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="(row, index) in report.rows" :key="row.id">
                        <td :title="row.description">{{ row.title }}</td>
                        <td v-for="library in report.libraries" :key="library.name">
                            <em v-if="!library.cells[index]!.ran">{{ library.cells[index]!.text }}</em>
                            <template v-else>{{ library.cells[index]!.text }}</template>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>

        <h2>Cases</h2>
        <dl>
            <template v-for="row in report.rows" :key="row.id">
                <dt>{{ row.title }}</dt>
                <dd>
                    {{ row.description }}
                    <template v-if="row.tested">lamassu's test asserts it: {{ row.tested }}</template>
                    <template v-else>Reported, never tested.</template>
                </dd>
            </template>
        </dl>
    </template>
</template>

<style scoped>
/* Seven libraries are wider than the page: the table scrolls on its own, rather than the page */
.lamassu-comparison {
    overflow-x: auto;
}

.lamassu-comparison td {
    min-width: 12rem;
    vertical-align: top;
}
</style>
