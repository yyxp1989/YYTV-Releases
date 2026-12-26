import { execFileSync } from 'node:child_process';
import media from './build-media.cjs';
import lvguoBuild from '../hongguo/build-lvguo.cjs';

await lvguoBuild.buildLvguo();
media.buildMedia();
execFileSync(process.execPath, ['desktop/scripts/build-short-filters.cjs'], { stdio: 'inherit' });
