export const CONTRACT_REVISIONS: ReadonlyArray<{
  readonly revision: number
  readonly rules: ReadonlyArray<string>
  readonly contract?: string
  readonly sealed?: true
}> = [
  {
    revision: 1,
    rules: [],
    sealed: true,
  },
  {
    revision: 2,
    rules: [],
    contract:
      "sha256:5fa46fb6b7a13dc9c0b28740122e256cc2de467bb00be075c0bd2d199c67a503",
    sealed: true,
  },
  {
    revision: 3,
    rules: [
      "task-create-takes-no-due-at-depth-0",
      "task-create-takes-no-due-at-depth-1",
      "task-create-takes-no-due-at-depth-2",
      "task-create-takes-no-due-at-depth-3",
      "task-create-takes-no-due-at-depth-4",
      "task-create-takes-no-due-at-depth-5",
      "task-create-takes-no-due-at-depth-6",
      "task-create-takes-no-due-at-depth-7",
      "task-create-takes-no-due-at-depth-8",
      "task-create-takes-no-due-at-depth-9",
      "task-create-takes-no-due-at-depth-10",
      "task-create-takes-no-due-at-depth-11",
      "task-create-takes-no-due-at-depth-12",
      "task-create-takes-no-due-at-depth-13",
      "task-create-takes-no-due-at-depth-14",
      "task-create-takes-no-due-at-depth-15",
      "task-create-takes-no-due-at-depth-16",
      "task-create-takes-no-due-at-depth-17",
      "task-create-takes-no-due-at-depth-18",
      "task-create-takes-no-due-at-depth-19",
      "task-create-takes-no-due-at-depth-20",
      "task-create-takes-no-due-at-depth-21",
      "task-create-takes-no-due-at-depth-22",
      "task-create-takes-no-due-at-depth-23",
      "task-create-takes-no-due-at-depth-24",
      "task-create-takes-no-due-at-depth-25",
      "task-create-takes-no-due-at-depth-26",
      "task-create-takes-no-due-at-depth-27",
      "task-create-takes-no-due-at-depth-28",
      "task-create-takes-no-due-at-depth-29",
      "task-create-takes-no-due-at-depth-30",
    ],
    contract:
      "sha256:932a1a55b98d309a2f6e55df87e531e7fa82992c83e8d655d27288be4b76f0ae",
    sealed: true,
  },
]
