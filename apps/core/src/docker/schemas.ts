// A API do Docker manda null em campos que os tipos do dockerode dizem ser sempre arrays/objetos
// (achado 1 do spike). Toda resposta passa por aqui antes de chegar no resto do código.
import { z } from 'zod'

const list = <T extends z.ZodType>(item: T) =>
  z
    .array(item)
    .nullish()
    .transform((v) => v ?? [])
const labels = z
  .record(z.string(), z.string())
  .nullish()
  .transform((v) => v ?? {})

export const DockerContainerListItem = z.object({
  Id: z.string(),
  Names: list(z.string()),
  Image: z.string(),
  ImageID: z.string().nullish(),
  State: z.string(),
  Status: z.string(),
  Created: z.number(),
  Labels: labels,
  Ports: list(
    z.object({
      IP: z.string().nullish(),
      PrivatePort: z.number(),
      PublicPort: z.number().nullish(),
      Type: z.string(),
    }),
  ),
  Mounts: list(
    z.object({
      Type: z.string().nullish(),
      Name: z.string().nullish(),
      Source: z.string().nullish(),
      Destination: z.string().nullish(),
      RW: z.boolean().nullish(),
    }),
  ),
  NetworkSettings: z
    .object({ Networks: z.record(z.string(), z.unknown()).nullish() })
    .nullish(),
})
export type DockerContainerListItem = z.infer<typeof DockerContainerListItem>

export const DockerInspect = z.object({
  Id: z.string(),
  Name: z.string(),
  Created: z.string(),
  Config: z.object({
    Image: z.string(),
    Labels: labels,
    Env: list(z.string()),
    Cmd: list(z.string()),
    Entrypoint: list(z.string()),
    Tty: z.boolean().nullish(),
  }),
  State: z.object({
    Status: z.string(),
    Running: z.boolean(),
    StartedAt: z.string().nullish(),
    Health: z.object({ Status: z.string() }).nullish(),
  }),
  HostConfig: z.object({
    RestartPolicy: z.object({ Name: z.string().nullish() }).nullish(),
    NetworkMode: z.string().nullish(),
    Privileged: z.boolean().nullish(),
  }),
  Mounts: list(
    z.object({
      Type: z.string(),
      Name: z.string().nullish(),
      Source: z.string().nullish(),
      Destination: z.string(),
      RW: z.boolean().nullish(),
    }),
  ),
  NetworkSettings: z.object({ Networks: z.record(z.string(), z.unknown()).nullish() }).nullish(),
})
export type DockerInspect = z.infer<typeof DockerInspect>

export const DockerStats = z.object({
  cpu_stats: z.object({
    cpu_usage: z.object({ total_usage: z.number(), percpu_usage: list(z.number()) }),
    system_cpu_usage: z.number().nullish(),
    online_cpus: z.number().nullish(),
  }),
  precpu_stats: z.object({
    cpu_usage: z.object({ total_usage: z.number() }),
    system_cpu_usage: z.number().nullish(),
  }),
  memory_stats: z
    .object({
      usage: z.number().nullish(),
      limit: z.number().nullish(),
      stats: z.record(z.string(), z.number()).nullish(),
    })
    .nullish(),
  networks: z.record(z.string(), z.object({ rx_bytes: z.number(), tx_bytes: z.number() })).nullish(),
  pids_stats: z.object({ current: z.number().nullish() }).nullish(),
})

export const DockerImage = z.object({
  Id: z.string(),
  RepoTags: list(z.string()),
  Size: z.number(),
  Created: z.number(),
})

export const DockerVolumes = z.object({
  Volumes: list(
    z.object({
      Name: z.string(),
      Driver: z.string(),
      Mountpoint: z.string(),
      CreatedAt: z.string().nullish(),
    }),
  ),
})

export const DockerNetwork = z.object({
  Id: z.string(),
  Name: z.string(),
  Driver: z.string(),
  Scope: z.string(),
  Internal: z.boolean().nullish(),
})

export const DockerInfo = z.object({
  Name: z.string(),
  OperatingSystem: z.string(),
  KernelVersion: z.string(),
  Architecture: z.string(),
  NCPU: z.number(),
  MemTotal: z.number(),
  ServerVersion: z.string(),
  ContainersRunning: z.number(),
  ContainersStopped: z.number(),
  ContainersPaused: z.number().nullish(),
  Images: z.number(),
})
