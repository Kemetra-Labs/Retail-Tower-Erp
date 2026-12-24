/**
 * A sweep worker whose processor claims before it sends: once shutdown starts it makes no new claim,
 * so a send is not cut off from its "sent" record by the closing pool. A worker-level error logs its
 * class only: a BullMQ / Redis message can embed a connection string.
 */
import type { JobLike, WorkerFactory } from "../email";
import { defaultWorkerLogger, logWorkerErrorClass, RepeatableWorker } from "./repeatable-worker";

interface StoppableSweep {
  stop(): void;
  process(jobName: string): Promise<unknown>;
}

export abstract class StoppableSweepWorker extends RepeatableWorker {
  constructor(
    private readonly sweep: StoppableSweep,
    private readonly component: string,
    queueName: string,
    workerFactory: WorkerFactory,
  ) {
    super(queueName, workerFactory);
  }

  override async close(): Promise<void> {
    this.sweep.stop();
    await super.close();
  }

  protected async handleJob(job: JobLike): Promise<void> {
    await this.sweep.process(job.name);
  }

  protected onWorkerError(err: Error): void {
    logWorkerErrorClass(defaultWorkerLogger(this.component), this.component, err);
  }
}
