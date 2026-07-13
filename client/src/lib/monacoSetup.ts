// Monaco Editor はビルド済み AMD 版 (client/public/monaco/vs) をローカル配信して使う。
// - CDN 読み込みはオフライン/サンドボックス環境で失敗する
// - ESM 版を Vite でバンドルすると virtiofs 上ではビルドが極端に遅くなる
// アセットは scripts/copy-monaco.sh が node_modules/monaco-editor/min/vs からコピーする。
import { loader } from '@monaco-editor/react';

loader.config({ paths: { vs: '/monaco/vs' } });
