import "reflect-metadata";
import { Column, Entity, PrimaryColumn } from "typeorm";

/** The app's table, as a TypeORM entity. EzSync syncs it as the `todos` collection. */
@Entity("todos")
export class Todo {
  // String ids: records are created on many devices, so auto-increment numbers would collide.
  @PrimaryColumn("text")
  id!: string;

  @Column("text")
  title!: string;

  @Column("boolean", { default: false })
  completed!: boolean;

  @Column("integer")
  updatedAt!: number;
}
