import { currentWorld } from "./worldState";

export default function getLocations() {
  return currentWorld().locations;
}
