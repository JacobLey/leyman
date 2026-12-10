<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

type Probe = { control: string; mistake: string } | { cannot: string };
interface LibraryReport {
    name: string;
    packageName: string;
    version: string;
    with: { packageName: string; version: string }[];
    probes: Record<string, Probe>;
    cells: { text: string }[];
}
interface Report {
    generatedAt: string;
    commit: string;
    schemas: string[];
    samples: { schema: string; label: string; value: unknown; valid: boolean }[];
    rows: { id: string; title: string; description: string; probe?: string }[];
    libraries: LibraryReport[];
}

// The nightly `comparison-report.yml` workflow commits here. It is fetched by the browser, so that every deploy of the
// site doesn't have to carry it
const reportUrl =
    'https://raw.githubusercontent.com/JacobLey/leyman/refs/reports/comparison/juniper.json';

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

const versionOf = ({ name, version, with: others }: LibraryReport): string =>
    [`${name} ${version}`, ...others.map(other => `${other.packageName} ${other.version}`)].join(
        ', with '
    );

const probeRows = computed(() => report.value?.rows.filter(row => row.probe !== undefined) ?? []);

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
                <a :href="`https://www.npmjs.com/package/${library.packageName}`">{{ library.name }}</a>:
                {{ versionOf(library) }}
            </li>
        </ul>

        <h2>Results</h2>
        <p>Hover over a check to see what it does.</p>
        <table>
            <thead>
                <tr>
                    <th>Check</th>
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

        <h2>Checks</h2>
        <dl>
            <template v-for="row in report.rows" :key="row.id">
                <dt>{{ row.title }}</dt>
                <dd>{{ row.description }}</dd>
            </template>
        </dl>

        <h2>Samples</h2>
        <p>Each is valid or invalid by design, the same for every library.</p>
        <table>
            <thead>
                <tr>
                    <th>Schema</th>
                    <th>Sample</th>
                    <th>Valid</th>
                    <th>Value</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="sample in report.samples" :key="`${sample.schema}: ${sample.label}`">
                    <td>{{ sample.schema }}</td>
                    <td>{{ sample.label }}</td>
                    <td>{{ sample.valid ? 'Yes' : 'No' }}</td>
                    <td><code>{{ JSON.stringify(sample.value) }}</code></td>
                </tr>
            </tbody>
        </table>

        <h2>Mistakes</h2>
        <p>
            Each library's code for each mistake. It is type-checked beside the same code without the mistake,
            which must compile for the result to count.
        </p>
        <template v-for="row in probeRows" :key="row.id">
            <h3>{{ row.title }}</h3>
            <ul>
                <li v-for="library in report.libraries" :key="library.name">
                    {{ library.name }}:
                    <template v-if="'mistake' in library.probes[row.probe!]!">
                        <code>{{ (library.probes[row.probe!] as { mistake: string }).mistake }}</code>
                    </template>
                    <template v-else>
                        can't be written, since {{ (library.probes[row.probe!] as { cannot: string }).cannot }}
                    </template>
                </li>
            </ul>
        </template>
    </template>
</template>
