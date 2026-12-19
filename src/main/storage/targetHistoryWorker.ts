import { parentPort, workerData } from 'node:worker_threads'
import { stageLegacyHistory, TargetHistory } from './targetHistory'

const { legacy, stage } = workerData
if (stage) stageLegacyHistory(legacy, stage)
else parentPort!.postMessage(new TargetHistory(legacy).list())
