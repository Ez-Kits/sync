import { openStorage } from "../setup";

/** A database in memory, so that the demos leave nothing behind. */
export const dbStorage = openStorage();
