import { readFileSync } from 'node:fs';
import { minVersion, satisfies } from 'semver';
import { describe, expect, it } from 'vitest';

/**
 * The pipeline installs with `engine-strict` on the oldest Node we support,
 * while a developer's machine usually runs a newer one. A dependency that
 * needs a newer Node installs fine here and fails there (ts-fsrs 6, 0.12.0).
 */
describe('Node version', () => {
	const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
	const supported = read('package.json').engines?.node as string | undefined;

	it('is declared', () => {
		expect(supported).toBeTruthy();
	});

	it('is new enough for every dependency', () => {
		const oldest = minVersion(supported!)!.version;
		const packages = read('package-lock.json').packages as Record<string, { engines?: { node?: string } }>;
		const tooNew = Object.entries(packages)
			.filter(([, pkg]) => pkg.engines?.node && !satisfies(oldest, pkg.engines.node))
			.map(([path, pkg]) => `${path.replace(/^.*node_modules\//, '')} needs Node ${pkg.engines!.node}`);
		expect(tooNew, `with Node ${oldest}, the oldest that package.json allows`).toEqual([]);
	});

	it('is what the pipelines install', () => {
		const major = minVersion(supported!)!.major;
		for (const workflow of ['ci.yml', 'deploy.yml', 'desktop.yml']) {
			const versions = [...readFileSync(`.github/workflows/${workflow}`, 'utf8').matchAll(/node-version:\s*'?(\d+)/g)].map((m) => Number(m[1]));
			expect(versions.length, workflow).toBeGreaterThan(0);
			for (const version of versions) expect(version, workflow).toBe(major);
		}
	});
});
